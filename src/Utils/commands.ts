import type { SignalMessage, AnyMessageContent } from '../types.js'
import { extractMessageText } from './messages.js'
import { isJidGroup, jidToId } from './jid.js'

export interface CommandContext {
  sock: CommandSocket
  msg: SignalMessage
  /** Command name as typed (lowercased), without the prefix. */
  command: string
  /** Arguments after the command. Quoted text stays together: !say "hello world" -> ['hello world']. */
  args: string[]
  /** Everything after the command name, as one string. */
  text: string
  /** Chat to reply to. */
  jid: string
  sender: string
  isGroup: boolean
  reply(content: string | AnyMessageContent): Promise<unknown>
}

export interface Command {
  name: string
  aliases?: string[]
  description?: string
  usage?: string
  groupOnly?: boolean
  dmOnly?: boolean
  ownerOnly?: boolean
  /** Per-user cooldown for this command, in ms. */
  cooldownMs?: number
  run(ctx: CommandContext): unknown | Promise<unknown>
}

export interface CommandSocket {
  sendMessage(jid: string, content: AnyMessageContent): Promise<unknown>
  ev: { on(event: any, listener: (...args: any[]) => void): unknown }
}

export interface CommandRouterOptions {
  /** One prefix or several. Default '!'. */
  prefix?: string | string[]
  /** User uuids (or JIDs) allowed to use `ownerOnly` commands. */
  owners?: string[]
  /** Default cooldown for commands that do not set their own (default 0). */
  cooldownMs?: number
  /** Called when a command throws. Default: logs to console.error and replies "Something went wrong." */
  onError?(err: unknown, ctx: CommandContext): void | Promise<void>
  /** Called when a user is blocked (cooldown, owner-only, wrong chat type). */
  onDenied?(reason: 'cooldown' | 'owner' | 'group' | 'dm', ctx: CommandContext): void | Promise<void>
}

export function parseArgs(input: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(input))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

/**
 * Prefix-command router for bots.
 *
 *   const router = createCommandRouter(sock, { prefix: '!', owners: ['my-uuid'] })
 *   router.command({ name: 'ping', run: (c) => c.reply('pong') })
 *   router.bind()
 */
export function createCommandRouter(sock: CommandSocket, options: CommandRouterOptions = {}) {
  const prefixes = ([] as string[]).concat(options.prefix ?? '!')
  const owners = new Set((options.owners ?? []).map(jidToId))
  const commands = new Map<string, Command>()
  const lastUsed = new Map<string, number>()

  function register(cmd: Command) {
    commands.set(cmd.name.toLowerCase(), cmd)
    for (const a of cmd.aliases ?? []) commands.set(a.toLowerCase(), cmd)
    return router
  }

  async function handle(msg: SignalMessage): Promise<boolean> {
    if (msg.key.fromMe || msg.isReaction) return false
    const raw = extractMessageText(msg)?.trim()
    if (!raw) return false
    const prefix = prefixes.find((p) => raw.startsWith(p))
    if (!prefix) return false

    const body = raw.slice(prefix.length).trim()
    const [name = '', ...rest] = body.split(/\s+/)
    const cmd = commands.get(name.toLowerCase())
    if (!cmd) return false

    const jid = msg.key.remoteJid
    const text = body.slice(name.length).trim()
    const ctx: CommandContext = {
      sock,
      msg,
      command: name.toLowerCase(),
      args: parseArgs(text),
      text,
      jid,
      sender: msg.senderUuid,
      isGroup: isJidGroup(jid),
      reply: (c) => sock.sendMessage(jid, typeof c === 'string' ? { text: c } : c),
    }
    void rest

    const deny = async (reason: 'cooldown' | 'owner' | 'group' | 'dm') => {
      await options.onDenied?.(reason, ctx)
      return true
    }

    if (cmd.groupOnly && !ctx.isGroup) return deny('group')
    if (cmd.dmOnly && ctx.isGroup) return deny('dm')
    if (cmd.ownerOnly && !owners.has(jidToId(ctx.sender))) return deny('owner')

    const cooldown = cmd.cooldownMs ?? options.cooldownMs ?? 0
    if (cooldown > 0) {
      const key = `${cmd.name}:${ctx.sender}`
      const now = Date.now()
      if (now - (lastUsed.get(key) ?? 0) < cooldown) return deny('cooldown')
      lastUsed.set(key, now)
    }

    try {
      await cmd.run(ctx)
    } catch (err) {
      if (options.onError) await options.onError(err, ctx)
      else {
        console.error(`Command "${cmd.name}" failed:`, err)
        await ctx.reply('Something went wrong.').catch(() => {})
      }
    }
    return true
  }

  const router = {
    command: register,
    commands: () => [...new Set(commands.values())],
    handle,
    /** Start routing every incoming message from the socket. */
    bind() {
      sock.ev.on('messages.upsert', (msgs: SignalMessage[]) => {
        for (const m of msgs) void handle(m)
      })
      return router
    },
    /** A ready-made help message listing every command. */
    helpText(title = 'Commands') {
      const p = prefixes[0]
      const lines = router
        .commands()
        .map((c) => `${p}${c.name}${c.usage ? ' ' + c.usage : ''}${c.description ? ' – ' + c.description : ''}`)
      return `${title}\n${lines.join('\n')}`
    },
  }
  return router
}
