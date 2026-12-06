import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { EngineMessage, SignalEngine } from './types.js'
import { RpcProcess, SignalCliError, type RpcNotification } from './jsonrpc.js'

export { SignalCliError } from './jsonrpc.js'

export interface SignalCliEngineOptions {
  /** Path to the signal-cli program. Default: $SIGNAL_CLI_PATH or "signal-cli". */
  binary?: string
  /** Where signal-cli keeps its data. Default: <auth folder>/signal-cli */
  configDir?: (dataPath: string) => string
  /** Extra arguments placed before the sub-command, e.g. ['--verbose']. */
  extraArgs?: string[]
  /** How long to wait for the QR to be scanned, in ms. Default 5 minutes. */
  linkTimeoutMs?: number
  /** Environment for the signal-cli process (e.g. JAVA_HOME). Default: process.env */
  env?: NodeJS.ProcessEnv
}

interface Account {
  number: string
  uuid?: string
}

interface Session {
  configDir: string
  account?: Account
  runtime?: RpcProcess
  linking?: { proc: RpcProcess; uri: string; before: string[] }
  receiver?: (msg: EngineMessage) => void
  stopReceive?: () => void
  /** message timestamp -> author, so reactions can name the author of the target message */
  authors: Map<number, string>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Signal group ids are long base64 strings; people are +numbers or UUIDs. */
export function looksLikeGroupId(id: string): boolean {
  return !id.startsWith('+') && !UUID_RE.test(id) && id.length >= 24
}

function recipientParams(target: string): Record<string, unknown> {
  return looksLikeGroupId(target) ? { groupId: target } : { recipient: [target] }
}

/** Run `signal-cli --version`. Resolves with the version text, rejects with ERR_SIGNAL_CLI_MISSING. */
export function signalCliVersion(binary = process.env.SIGNAL_CLI_PATH || 'signal-cli', env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, ['--version'], { timeout: 30_000, env: env ?? process.env }, (err, stdout, stderr) => {
      if (err) {
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
        reject(
          new SignalCliError(
            missing
              ? `signal-cli was not found ("${binary}"). Install it or set SIGNAL_CLI_PATH.`
              : `signal-cli did not start: ${String(stderr || err.message).trim().slice(0, 300)}`,
            missing ? 'ERR_SIGNAL_CLI_MISSING' : 'ERR_SIGNAL_CLI_SPAWN'
          )
        )
        return
      }
      resolve(String(stdout).trim())
    })
  })
}

/**
 * Signal engine that drives the open-source `signal-cli` program over JSON-RPC.
 * signal-cli must be installed (see docs/SIGNAL-CLI.md). It is started as a separate process, so
 * its AGPL license applies to signal-cli itself, not to your bot.
 */
export function createSignalCliEngine(options: SignalCliEngineOptions = {}): SignalEngine {
  const binary = () => options.binary ?? process.env.SIGNAL_CLI_PATH ?? 'signal-cli'
  const sessions = new Map<string, Session>()

  function session(dataPath: string): Session {
    let s = sessions.get(dataPath)
    if (!s) {
      s = { configDir: options.configDir ? options.configDir(dataPath) : join(dataPath, 'signal-cli'), authors: new Map() }
      sessions.set(dataPath, s)
    }
    return s
  }

  const accountFile = (dataPath: string) => join(dataPath, 'signal-cli-account.json')

  async function readAccountFile(dataPath: string): Promise<Account | undefined> {
    try {
      const a = JSON.parse(await readFile(accountFile(dataPath), 'utf8'))
      return a?.number ? { number: a.number, uuid: a.uuid } : undefined
    } catch {
      return undefined
    }
  }

  async function accountsFromDisk(configDir: string): Promise<Account[]> {
    try {
      const raw = JSON.parse(await readFile(join(configDir, 'data', 'accounts.json'), 'utf8'))
      return (raw?.accounts ?? []).filter((a: any) => a?.number).map((a: any) => ({ number: a.number, uuid: a.uuid }))
    } catch {
      return []
    }
  }

  function spawnCli(s: Session, sub: string[], account?: string): RpcProcess {
    const args = ['--config', s.configDir, ...(options.extraArgs ?? []), ...(account ? ['-a', account] : []), ...sub]
    return new RpcProcess(binary(), args, options.env)
  }

  async function ensureConfigDir(s: Session) {
    await mkdir(s.configDir, { recursive: true })
  }

  /** Start (or reuse) the long-running single-account signal-cli process. */
  async function runtime(dataPath: string): Promise<{ s: Session; rpc: RpcProcess }> {
    const s = session(dataPath)
    if (!s.account) s.account = await readAccountFile(dataPath)
    if (!s.account) throw new SignalCliError('No Signal account is linked yet. Link a device first.', 'ERR_SIGNAL_NOT_LINKED')
    if (s.runtime?.alive) return { s, rpc: s.runtime }

    await ensureConfigDir(s)
    const rpc = spawnCli(s, ['jsonRpc', '--receive-mode=on-start'], s.account.number)
    s.runtime = rpc
    rpc.on('notification', (n: RpcNotification) => onNotification(s, n))
    rpc.on('exit', () => {
      if (s.runtime === rpc) s.runtime = undefined
    })
    return { s, rpc }
  }

  function onNotification(s: Session, n: RpcNotification) {
    if (n.method !== 'receive') return
    const msg = mapEnvelope(n.params?.envelope ?? n.params?.result?.envelope, s)
    if (msg) s.receiver?.(msg)
  }

  function mapEnvelope(env: any, s: Session): EngineMessage | null {
    if (!env) return null
    const dm = env.dataMessage
    if (!dm) return null // typing, receipts, sync of our own sends, calls, ... are ignored
    const senderUuid: string = env.sourceUuid ?? env.sourceNumber ?? env.source ?? ''
    if (!senderUuid) return null
    const timestamp: number = env.timestamp ?? dm.timestamp ?? Date.now()
    const groupId: string | null = dm.groupInfo?.groupId ?? null
    s.authors.set(timestamp, senderUuid)
    if (s.authors.size > 3000) {
      const oldest = s.authors.keys().next().value
      if (oldest !== undefined) s.authors.delete(oldest)
    }

    if (dm.reaction) {
      if (dm.reaction.isRemove) return null
      return {
        senderUuid,
        groupId,
        timestamp,
        isReaction: true,
        reactionEmoji: dm.reaction.emoji,
        reactionTargetTimestamp: dm.reaction.targetSentTimestamp,
      }
    }

    const attachments = (dm.attachments ?? []).map((a: any) => ({
      contentType: a.contentType,
      fileName: a.filename ?? a.fileName ?? null,
      size: a.size ?? null,
      id: a.id,
    }))
    if (!dm.message && attachments.length === 0) return null
    return { text: dm.message ?? null, senderUuid, groupId, timestamp, attachments }
  }

  async function call(dataPath: string, method: string, params: Record<string, unknown> = {}, timeout?: number) {
    const { rpc } = await runtime(dataPath)
    return rpc.request(method, params, timeout)
  }

  function remember(dataPath: string, result: any): { timestamp?: number } {
    const ts: number | undefined = result?.timestamp
    const s = session(dataPath)
    if (ts && s.account) s.authors.set(ts, s.account.uuid ?? s.account.number)
    return { timestamp: ts }
  }

  const engine: SignalEngine = {
    name: 'signal-cli',

    // ---------- linking ----------
    async link(dataPath, deviceName) {
      const s = session(dataPath)
      await ensureConfigDir(s)
      await signalCliVersion(binary(), options.env) // fail early with a clear message
      if (s.linking) await s.linking.proc.close().catch(() => {})
      const proc = spawnCli(s, ['jsonRpc', '--receive-mode=manual'])
      const before = (await accountsFromDisk(s.configDir)).map((a) => a.number)
      const res = await proc.request('startLink', {}, 60_000)
      const uri: string | undefined = res?.deviceLinkUri
      if (!uri) {
        await proc.close().catch(() => {})
        throw new SignalCliError('signal-cli did not return a link address', 'ERR_SIGNAL_CLI_RPC')
      }
      s.linking = { proc, uri, before }
      ;(s.linking as any).deviceName = deviceName
      return uri
    },

    async finishLink(dataPath) {
      const s = session(dataPath)
      const l = s.linking as (Session['linking'] & { deviceName?: string }) | undefined
      if (!l) throw new SignalCliError('link() must be called before finishLink()', 'ERR_SIGNAL_CLI')
      try {
        await l.proc.request('finishLink', { deviceLinkUri: l.uri, deviceName: l.deviceName ?? 'Signal Baileys' }, options.linkTimeoutMs ?? 300_000)

        let account = (await accountsFromDisk(s.configDir)).find((a) => !l.before.includes(a.number))
        if (!account) {
          const list = await l.proc.request('listAccounts', {}, 30_000).catch(() => [])
          const numbers: string[] = (Array.isArray(list) ? list : []).map((a: any) => a?.number).filter(Boolean)
          const fresh = numbers.find((n) => !l.before.includes(n)) ?? numbers[numbers.length - 1]
          if (fresh) account = { number: fresh }
        }
        if (!account) throw new SignalCliError('Linked, but signal-cli did not report which account it is.', 'ERR_SIGNAL_CLI')
        s.account = account
        await writeFile(accountFile(dataPath), JSON.stringify(account))
      } finally {
        s.linking = undefined
        await l.proc.close().catch(() => {})
      }
    },

    async register(dataPath, phoneNumber, useVoice) {
      const s = session(dataPath)
      await ensureConfigDir(s)
      await signalCliVersion(binary(), options.env)
      if (s.linking) await s.linking.proc.close().catch(() => {})
      const proc = spawnCli(s, ['jsonRpc', '--receive-mode=manual'])
      s.linking = { proc, uri: '', before: [] }
      ;(s.linking as any).number = phoneNumber
      await proc.request('register', { account: phoneNumber, voice: !!useVoice }, 120_000)
    },

    async confirmRegistration(dataPath, code) {
      const s = session(dataPath)
      const l = s.linking as (Session['linking'] & { number?: string }) | undefined
      if (!l?.number) throw new SignalCliError('Call register() first.', 'ERR_SIGNAL_CLI')
      try {
        await l.proc.request('verify', { account: l.number, verificationCode: code.replace(/\D/g, '') }, 120_000)
        const account = (await accountsFromDisk(s.configDir)).find((a) => a.number === l.number) ?? { number: l.number }
        s.account = account
        await writeFile(accountFile(dataPath), JSON.stringify(account))
      } finally {
        s.linking = undefined
        await l.proc.close().catch(() => {})
      }
    },

    // ---------- receiving ----------
    async receiveMessages(dataPath, onMessage) {
      const { s, rpc } = await runtime(dataPath)
      s.receiver = onMessage
      await new Promise<void>((resolve, reject) => {
        const onExit = (_c: unknown, _s: unknown, reason: Error) => {
          s.stopReceive = undefined
          s.receiver = undefined
          reject(reason)
        }
        s.stopReceive = () => {
          rpc.off('exit', onExit)
          s.stopReceive = undefined
          s.receiver = undefined
          resolve()
        }
        if (!rpc.alive) onExit(null, null, new SignalCliError('signal-cli stopped', 'ERR_SIGNAL_CLI_EXITED'))
        else rpc.once('exit', onExit)
      })
    },

    async stopReceiving(dataPath) {
      const s = sessions.get(dataPath)
      if (!s) return
      s.stopReceive?.()
      const rt = s.runtime
      s.runtime = undefined
      await rt?.close().catch(() => {})
    },

    // ---------- sending ----------
    async sendMessage(dataPath, recipient, text) {
      return remember(dataPath, await call(dataPath, 'send', { recipient: [recipient], message: text }))
    },

    async sendGroupMessage(dataPath, groupId, text) {
      return remember(dataPath, await call(dataPath, 'send', { groupId, message: text }))
    },

    async sendReaction(dataPath, target, emoji, targetTimestamp) {
      const s = session(dataPath)
      const group = looksLikeGroupId(target)
      const author = s.authors.get(targetTimestamp) ?? (group ? undefined : target)
      if (!author) {
        throw new SignalCliError(
          'Cannot react: the author of that message is unknown (it was not seen since this bot started).',
          'ERR_SIGNAL_REACTION_TARGET'
        )
      }
      await call(dataPath, 'sendReaction', { ...recipientParams(target), emoji, targetAuthor: author, targetTimestamp })
    },

    // ---------- account data ----------
    async getProfile(dataPath) {
      const s = session(dataPath)
      if (!s.account) s.account = await readAccountFile(dataPath)
      if (!s.account) throw new SignalCliError('No Signal account is linked yet.', 'ERR_SIGNAL_NOT_LINKED')
      if (!s.account.uuid) {
        const match = (await accountsFromDisk(s.configDir)).find((a) => a.number === s.account!.number)
        if (match?.uuid) s.account.uuid = match.uuid
      }
      return { uuid: s.account.uuid ?? s.account.number, phoneNumber: s.account.number }
    },

    async listContacts(dataPath) {
      const list = await call(dataPath, 'listContacts', {})
      return (Array.isArray(list) ? list : [])
        .filter((c: any) => c?.uuid || c?.number)
        .map((c: any) => ({
          uuid: c.uuid ?? c.number,
          phoneNumber: c.number ?? null,
          name: c.name || c.profile?.givenName || c.profileName || null,
        }))
    },

    async listGroups(dataPath) {
      const list = await call(dataPath, 'listGroups', {})
      return (Array.isArray(list) ? list : []).map((g: any) => ({
        id: g.id,
        name: g.name ?? '',
        description: g.description ?? null,
        membersCount: Array.isArray(g.members) ? g.members.length : 0,
      }))
    },

    // ---------- extras ----------
    async sendTyping(dataPath, target, started) {
      await call(dataPath, 'sendTyping', { ...recipientParams(target), stop: !started })
    },

    async sendReadReceipt(dataPath, sender, timestamps) {
      await call(dataPath, 'sendReceipt', { recipient: [sender], targetTimestamp: timestamps, type: 'read' })
    },

    async sendDeleteMessage(dataPath, target, targetTimestamp) {
      await call(dataPath, 'remoteDelete', { ...recipientParams(target), targetTimestamp })
    },

    async sendMessageWithAttachment(dataPath, recipient, text, filePath) {
      const r = remember(dataPath, await call(dataPath, 'send', { recipient: [recipient], ...(text ? { message: text } : {}), attachment: [filePath] }, 120_000))
      return { timestamp: r.timestamp ?? Date.now() }
    },

    async sendGroupMessageWithAttachment(dataPath, groupId, text, filePath) {
      const r = remember(dataPath, await call(dataPath, 'send', { groupId, ...(text ? { message: text } : {}), attachment: [filePath] }, 120_000))
      return { timestamp: r.timestamp ?? Date.now() }
    },

    async downloadAttachment(dataPath, attachment) {
      const id = String((attachment as any).id ?? '')
      if (!id) throw new SignalCliError('This attachment has no id, so it cannot be downloaded.', 'ERR_SIGNAL_ATTACHMENT')
      try {
        const res = await call(dataPath, 'getAttachment', { id }, 120_000)
        const data: string | undefined = typeof res === 'string' ? res : res?.data
        if (data) return Buffer.from(data, 'base64')
      } catch {
        /* fall back to the file signal-cli already saved */
      }
      const s = session(dataPath)
      return readFile(join(s.configDir, 'attachments', id.replace(/[^\w.\-]/g, '')))
    },
  }
  return engine
}
