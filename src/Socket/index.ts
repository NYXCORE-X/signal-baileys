import { EventEmitter } from 'node:events'
import type { Logger } from 'pino'
import type { SignalEngine } from '../Engine/types.js'
import { createDefaultEngine, probeEngine } from '../Engine/default.js'
import type {
  SignalSocketConfig,
  SignalEventMap,
  SignalMessage,
  ConnectionUpdate,
  SignalProfile,
  SignalContact,
  SignalGroup,
  AnyMessageContent,
  SignalAttachment,
} from '../types.js'
import { resolveAuthPath } from '../Utils/auth.js'
import { makeLogger } from '../Utils/logger.js'
import { printQRToTerminal } from '../Utils/qr.js'
import {
  downloadMediaMessage as downloadMediaMessageHelper,
  downloadAttachment as downloadAttachmentHelper,
  sendMediaMessage,
} from '../Utils/media.js'
import {
  hasNativeDownload,
  hasNativeUpload,
  hasNativeTyping,
  hasNativeReadReceipt,
  hasNativeDelete,
  nativeMissingError,
} from '../Utils/native.js'
import { isJidGroup, jidToId, jidNormalizedUser } from '../Utils/jid.js'

export type SignalSocket = ReturnType<typeof makeSignalSocket>

function isGroupJid(jid: string): boolean {
  return isJidGroup(jid) || (!jid.includes('@') && jid.length >= 32 && !jid.includes('-'))
}

const stripJid = jidToId

function mapAttachments(raw: any[], downloadAvailable: boolean): SignalAttachment[] {
  if (!Array.isArray(raw)) return []
  return raw.map((a) => {
    const contentType = a.contentType ?? a.content_type ?? 'application/octet-stream'
    const fileName = a.fileName ?? a.file_name ?? null
    const size = a.size ?? null
    // Keep unknown fields for future native download pointers (cdnKey, digest, …)
    const known = new Set([
      'contentType',
      'content_type',
      'fileName',
      'file_name',
      'size',
    ])
    const rawExtra: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(a)) {
      if (!known.has(k)) rawExtra[k] = v
    }
    return {
      contentType,
      fileName,
      size,
      downloadAvailable,
      raw: Object.keys(rawExtra).length ? rawExtra : { contentType, fileName, size },
    }
  })
}

function mapIncoming(raw: any, downloadAvailable: boolean): SignalMessage {
  const text = raw.text ?? null
  const senderUuid = raw.senderUuid ?? raw.sender_uuid ?? ''
  const groupId = raw.groupId ?? raw.group_id ?? null
  const timestamp = Number(raw.timestamp ?? Date.now())
  const attachments = mapAttachments(raw.attachments ?? [], downloadAvailable)
  const isReaction = !!raw.isReaction

  let message: SignalMessage['message']

  if (isReaction) {
    message = {
      reactionMessage: {
        text: raw.reactionEmoji ?? raw.reaction_emoji ?? '',
        key: {
          id: String(raw.reactionTargetTimestamp ?? raw.reaction_target_timestamp ?? ''),
          remoteJid: groupId ? `${groupId}@g.us` : `${senderUuid}@s.signal`,
        },
      },
    }
  } else if (text) {
    message = { conversation: text }
  } else if (attachments.length) {
    const first = attachments[0]
    const ct = (first.contentType || '').toLowerCase()
    const fields = {
      mimetype: first.contentType,
      fileName: first.fileName ?? undefined,
      fileLength: first.size ?? undefined,
    }
    if (ct.startsWith('image/')) message = { imageMessage: fields }
    else if (ct.startsWith('video/')) message = { videoMessage: fields }
    else if (ct.startsWith('audio/')) message = { audioMessage: fields }
    else message = { documentMessage: fields }
  }

  return {
    key: {
      remoteJid: groupId ? `${groupId}@g.us` : `${senderUuid}@s.signal`,
      fromMe: false,
      id: String(timestamp),
    },
    messageTimestamp: timestamp,
    senderUuid,
    groupId,
    attachments,
    isReaction,
    isQueueEmpty: !!raw.isQueueEmpty,
    message,
  }
}

export function makeSignalSocket(config: SignalSocketConfig) {
  const dataPath = resolveAuthPath(config.auth)
  const engine: SignalEngine = config.engine ?? createDefaultEngine()
  const deviceName = config.deviceName ?? 'Signal Baileys'
  const logger: Logger = config.logger ?? makeLogger('info')
  const printQR = config.printQRInTerminal ?? false

  const ev = new EventEmitter() as EventEmitter & {
    on<E extends keyof SignalEventMap>(event: E, listener: SignalEventMap[E]): void
    emit<E extends keyof SignalEventMap>(
      event: E,
      ...args: Parameters<SignalEventMap[E]>
    ): boolean
  }

  let isLinked = false
  let receiveLoopRunning = false
  let closed = false
  let profileCache: SignalProfile | null = null
  let mediaCaps = { download: false, upload: false }
  let nativeCaps = { typing: false, readReceipts: false, delete: false }
  const autoReconnect = config.autoReconnect ?? true
  const baseDelay = config.reconnectDelayMs ?? 2000
  const maxAttempts = config.maxReconnectAttempts ?? 10
  let reconnectAttempts = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  const dedupe = config.dedupe ?? true
  const seen = new Map<string, number>()
  const sendGates = new Map<string, Promise<unknown>>()
  const lastSendAt = new Map<string, number>()

  function isDuplicate(m: SignalMessage): boolean {
    if (!dedupe) return false
    const k = `${m.key.remoteJid}|${m.senderUuid}|${m.messageTimestamp}|${m.isReaction ? 'r' : 'm'}|${m.message?.conversation ?? m.message?.reactionMessage?.text ?? ''}`
    const now = Date.now()
    if (seen.has(k)) return true
    seen.set(k, now)
    if (seen.size > 5000) for (const [key, t] of seen) if (now - t > 600_000 || seen.size > 4000) seen.delete(key)
    return false
  }

  function waitFor<T>(timeout: number, pick: (msgs: SignalMessage[]) => T | undefined): Promise<T | null> {
    return new Promise((resolve) => {
      const onUpsert = (msgs: SignalMessage[]) => {
        const r = pick(msgs)
        if (r !== undefined) done(r)
      }
      const timer = setTimeout(() => done(null), timeout)
      const done = (v: T | null) => {
        clearTimeout(timer)
        ;(ev as any).off('messages.upsert', onUpsert)
        resolve(v)
      }
      ;(ev as any).on('messages.upsert', onUpsert)
    })
  }

  const markLinked = () => {
    isLinked = true
    if (typeof config.auth === 'object' && config.auth !== null) config.auth.linked = true
  }

  const emitConnection = (update: ConnectionUpdate) => {
    ev.emit('connection.update', update)
  }

  async function probeMediaCaps() {
    try {
      await probeEngine(engine)
    } catch {
      /* ignore */
    }
    mediaCaps = { download: hasNativeDownload(engine), upload: hasNativeUpload(engine) }
    nativeCaps = {
      typing: hasNativeTyping(engine),
      readReceipts: hasNativeReadReceipt(engine),
      delete: hasNativeDelete(engine),
    }
    if (!mediaCaps.download || !mediaCaps.upload) {
      logger.debug(mediaCaps, 'Engine attachment download/upload not available — metadata only')
    }
  }

  async function startLinkFlow() {
    try {
      emitConnection({ connection: 'connecting' })
      const provisioningUrl = await engine.link(dataPath, deviceName)
      if (printQR) await printQRToTerminal(provisioningUrl)
      emitConnection({ connection: 'connecting', qr: provisioningUrl })
      await engine.finishLink(dataPath)
      markLinked()
      try {
        profileCache = await engine.getProfile(dataPath)
      } catch {
        /* ignore */
      }
      await probeMediaCaps()
      emitConnection({ connection: 'open', isNewLogin: true })
      logger.info({ phone: profileCache?.phoneNumber }, 'Device linked successfully')
      ev.emit('creds.update')
      await refreshContactsAndGroups()
      startReceiveLoop()
    } catch (err: any) {
      logger.error({ err }, 'Link flow failed')
      emitConnection({
        connection: 'close',
        lastDisconnect: { error: err, date: new Date() },
      })
    }
  }

  async function startPrimaryRegistration() {
    const reg = config.registration!
    try {
      emitConnection({ connection: 'connecting' })
      logger.info({ phone: reg.phoneNumber }, 'Starting primary registration')
      if (!engine.register) throw nativeMissingError('Primary registration')
      await engine.register(dataPath, reg.phoneNumber, !!reg.useVoice)
      emitConnection({ connection: 'connecting', registrationCodeRequired: true })
      logger.info('Awaiting SMS/voice confirmation code — call sock.confirmRegistration(code)')
    } catch (err: any) {
      logger.error({ err }, 'Primary registration failed')
      emitConnection({
        connection: 'close',
        lastDisconnect: { error: err, date: new Date() },
      })
      throw err
    }
  }

  async function tryExistingSession() {
    try {
      emitConnection({ connection: 'connecting' })
      const profile = await engine.getProfile(dataPath)
      markLinked()
      profileCache = profile
      await probeMediaCaps()
      logger.info({ phone: profile?.phoneNumber }, 'Restored existing session')
      emitConnection({ connection: 'open' })
      await refreshContactsAndGroups()
      startReceiveLoop()
      return true
    } catch {
      return false
    }
  }

  async function refreshContactsAndGroups() {
    try {
      const contacts = await engine.listContacts(dataPath)
      if (contacts?.length) ev.emit('contacts.upsert', contacts as SignalContact[])
    } catch (err) {
      logger.debug({ err }, 'listContacts failed')
    }
    try {
      const groups = await engine.listGroups(dataPath)
      if (groups?.length) ev.emit('groups.upsert', groups as SignalGroup[])
    } catch (err) {
      logger.debug({ err }, 'listGroups failed')
    }
  }

  function scheduleReconnect(err?: Error) {
    if (closed || reconnectTimer) return
    if (!autoReconnect || (maxAttempts > 0 && reconnectAttempts >= maxAttempts)) {
      emitConnection({
        connection: 'close',
        lastDisconnect: { error: err, date: new Date() },
      })
      return
    }
    reconnectAttempts += 1
    const delay = Math.min(baseDelay * 2 ** (reconnectAttempts - 1), 60_000)
    logger.warn({ attempt: reconnectAttempts, delay }, 'Receive loop dropped, reconnecting')
    emitConnection({
      connection: 'connecting',
      lastDisconnect: { error: err, date: new Date() },
    })
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!closed) startReceiveLoop()
    }, delay)
  }

  /** After a reconnect, call the connection healthy once the receive loop has stayed up for a moment. */
  let readyTimer: ReturnType<typeof setTimeout> | null = null

  function startReceiveLoop() {
    if (receiveLoopRunning || closed) return
    receiveLoopRunning = true
    if (reconnectAttempts > 0) {
      readyTimer = setTimeout(() => {
        readyTimer = null
        if (receiveLoopRunning && !closed && reconnectAttempts > 0) {
          reconnectAttempts = 0
          emitConnection({ connection: 'open' })
        }
      }, 1500)
    }
    ;(async () => {
      let failure: Error | undefined
      try {
        await engine.receiveMessages(dataPath, (raw: any) => {
          if (closed) return
          if (reconnectAttempts > 0) {
            reconnectAttempts = 0
            emitConnection({ connection: 'open' })
          }
          if (
            raw?.isQueueEmpty &&
            !raw?.text &&
            !raw?.isReaction &&
            !(raw?.attachments?.length)
          ) {
            return
          }
          const msg = mapIncoming(raw, mediaCaps.download)
          if (isDuplicate(msg)) return
          ev.emit('messages.upsert', [msg], 'notify')
        })
        failure = new Error('Receive stream ended')
      } catch (err: any) {
        failure = err
        if (!closed) logger.error({ err }, 'Receive loop error')
      } finally {
        receiveLoopRunning = false
        if (readyTimer) {
          clearTimeout(readyTimer)
          readyTimer = null
        }
      }
      if (!closed) scheduleReconnect(failure)
    })()
  }

  const sock = {
    ev,

    /** The engine this socket runs on. */
    engine,

    async connect() {
      closed = false
      const restored = await tryExistingSession()
      if (restored) return
      if (config.registration?.phoneNumber) {
        await startPrimaryRegistration()
        return
      }
      await startLinkFlow()
    },

    async confirmRegistration(code: string) {
      if (!engine.confirmRegistration) throw nativeMissingError('Primary registration')
      await engine.confirmRegistration(dataPath, code)
      markLinked()
      try {
        profileCache = await engine.getProfile(dataPath)
      } catch {
        /* ignore */
      }
      await probeMediaCaps()
      emitConnection({ connection: 'open', isNewLogin: true })
      ev.emit('creds.update')
      await refreshContactsAndGroups()
      startReceiveLoop()
      logger.info('Primary registration confirmed')
    },

    /**
     * Send text, reaction, or media.
     *
     * Media examples:
     *   await sock.sendMessage(jid, { image: { url: './pic.jpg' }, caption: 'hi' })
     *   await sock.sendMessage(jid, { document: { url: './file.pdf', fileName: 'file.pdf' } })
     */
    async sendMessage(
      jid: string,
      content: AnyMessageContent
    ): Promise<{ timestamp: number }> {
      if (typeof content === 'object' && content !== null && 'react' in content) {
        const { text: emoji, key } = content.react
        const target = stripJid(key.remoteJid || jid)
        await engine.sendReaction(dataPath, target, emoji, Number(key.id))
        return { timestamp: Date.now() }
      }

      const target = stripJid(jid)
      const group = isGroupJid(jid) || jid.endsWith('@g.us')

      if (typeof content === 'object' && content !== null) {
        if ('image' in content) {
          return sendMediaMessage(
            engine,
            dataPath,
            target,
            group,
            content.image,
            content.caption ?? content.image.caption
          )
        }
        if ('video' in content) {
          return sendMediaMessage(
            engine,
            dataPath,
            target,
            group,
            content.video,
            content.caption ?? content.video.caption
          )
        }
        if ('audio' in content) {
          return sendMediaMessage(engine, dataPath, target, group, content.audio)
        }
        if ('document' in content) {
          return sendMediaMessage(engine, dataPath, target, group, {
            ...content.document,
            mimetype: content.mimetype ?? content.document.mimetype,
            fileName: content.fileName ?? content.document.fileName,
          })
        }
      }

      const text = typeof content === 'string' ? content : (content as { text: string }).text
      if (group) {
        const result = await engine.sendGroupMessage(dataPath, target, text)
        return { timestamp: result?.timestamp ?? Date.now() }
      }
      const result = await engine.sendMessage(dataPath, target, text)
      return { timestamp: result?.timestamp ?? Date.now() }
    },

    async sendReaction(jid: string, emoji: string, targetTimestamp: number) {
      await engine.sendReaction(dataPath, stripJid(jid), emoji, targetTimestamp)
    },

    /**
     * Download media bytes for an incoming message.
     * Requires native `downloadAttachment` (not shipped yet in the native engine).
     */
    async downloadMediaMessage(
      message: SignalMessage,
      opts?: { attachmentIndex?: number }
    ): Promise<Buffer> {
      return downloadMediaMessageHelper(engine, dataPath, message, opts)
    },

    async downloadAttachment(attachment: SignalAttachment): Promise<Buffer> {
      return downloadAttachmentHelper(engine, dataPath, attachment)
    },

    /** Whether current native build supports attachment binary transfer */
    get mediaCapabilities() {
      return { ...mediaCaps }
    },

    /** Reply in the same chat as `msg`. (Quoted replies need engine support and are not used yet.) */
    async reply(msg: SignalMessage, content: AnyMessageContent) {
      return sock.sendMessage(msg.key.remoteJid, content)
    },

    /**
     * Send through a per-chat queue so messages go out one at a time with a small gap
     * (default 700ms + up to 300ms random jitter). Gentler on rate limits than a tight loop.
     */
    async sendQueued(
      jid: string,
      content: AnyMessageContent,
      opts: { minGap?: number; jitter?: number } = {}
    ): Promise<{ timestamp: number }> {
      const minGap = opts.minGap ?? 700
      const jitter = opts.jitter ?? 300
      const prev = sendGates.get(jid) ?? Promise.resolve()
      const run = prev.then(async () => {
        const wait = (lastSendAt.get(jid) ?? 0) + minGap + Math.random() * jitter - Date.now()
        if (wait > 0) await new Promise((r) => setTimeout(r, wait))
        try {
          return await sock.sendMessage(jid, content)
        } finally {
          lastSendAt.set(jid, Date.now())
        }
      })
      sendGates.set(jid, run.catch(() => {}))
      return run
    },

    /** Send the same content to many chats, one after another, with a delay (default 2500ms). */
    async sendBulk(
      jids: string[],
      content: AnyMessageContent,
      opts: { delay?: number } = {}
    ): Promise<Array<{ jid: string; ok: boolean; timestamp?: number; error?: unknown }>> {
      const delay = opts.delay ?? 2500
      const results: Array<{ jid: string; ok: boolean; timestamp?: number; error?: unknown }> = []
      for (let i = 0; i < jids.length; i++) {
        if (i > 0 && delay > 0) await new Promise((r) => setTimeout(r, delay))
        try {
          const r = await sock.sendMessage(jids[i], content)
          results.push({ jid: jids[i], ok: true, timestamp: r.timestamp })
        } catch (error) {
          results.push({ jid: jids[i], ok: false, error })
        }
      }
      return results
    },

    /** Wait for the next message in a chat. Resolves with the message, or null on timeout. */
    waitForMessage(
      jid: string,
      opts: { from?: string; timeout?: number; includeSelf?: boolean; filter?: (m: SignalMessage) => boolean } = {}
    ): Promise<SignalMessage | null> {
      const chat = jidNormalizedUser(jid)
      return waitFor(opts.timeout ?? 30_000, (msgs) =>
        msgs.find(
          (m) =>
            m.key.remoteJid === chat &&
            !m.isReaction &&
            (opts.includeSelf || !m.key.fromMe) &&
            (!opts.from || jidToId(m.senderUuid) === jidToId(opts.from)) &&
            (!opts.filter || opts.filter(m))
        )
      )
    },

    /** Wait for a text reply from one person. Resolves with { text, message }, or null on timeout. */
    async waitForReply(
      jid: string,
      from: string,
      opts: { timeout?: number } = {}
    ): Promise<{ text: string; message: SignalMessage } | null> {
      const message = await sock.waitForMessage(jid, {
        from,
        timeout: opts.timeout,
        filter: (m) => !!m.message?.conversation,
      })
      return message ? { text: message.message!.conversation!, message } : null
    },

    /** Wait for a reaction on a message you sent (optionally a specific emoji). */
    waitForReaction(
      target: { id: string },
      opts: { emoji?: string; timeout?: number } = {}
    ): Promise<{ emoji: string; from: string } | null> {
      return waitFor(opts.timeout ?? 30_000, (msgs) => {
        for (const m of msgs) {
          const r = m.message?.reactionMessage
          if (r && r.key.id === target.id && (!opts.emoji || r.text === opts.emoji)) {
            return { emoji: r.text, from: m.senderUuid }
          }
        }
        return undefined
      })
    },

    /** Quick health report: connection state, engine, capabilities, and anything that looks wrong. */
    diagnose() {
      const problems: string[] = []
      if (!isLinked) problems.push('Not linked / not connected yet')
      if (isLinked && !receiveLoopRunning && !closed) problems.push('Receive loop is not running')
      if (reconnectAttempts > 0) problems.push(`Reconnecting (attempt ${reconnectAttempts})`)
      if (closed) problems.push('Socket was ended with sock.end()')
      return {
        connected: isLinked && receiveLoopRunning && !closed,
        user: sock.user,
        engine: engine.name,
        capabilities: { ...mediaCaps, ...nativeCaps },
        reconnectAttempts,
        receiveLoopRunning,
        queuedChats: sendGates.size,
        problems,
        healthy: problems.length === 0,
      }
    },

    /** Show / hide the typing indicator. Needs native support (see `sock.capabilities`). */
    async sendTyping(jid: string, started = true): Promise<void> {
      await probeEngine(engine)
      if (!engine.sendTyping) throw nativeMissingError('Typing indicators')
      await engine.sendTyping(dataPath, stripJid(jid), started)
    },

    /** Mark messages from a sender as read. Needs native support. */
    async readMessages(keys: { remoteJid: string; id: string }[]): Promise<void> {
      await probeEngine(engine)
      if (!engine.sendReadReceipt) throw nativeMissingError('Read receipts')
      const bySender = new Map<string, number[]>()
      for (const k of keys) {
        const sender = stripJid(k.remoteJid)
        bySender.set(sender, [...(bySender.get(sender) ?? []), Number(k.id)])
      }
      for (const [sender, timestamps] of bySender) await engine.sendReadReceipt(dataPath, sender, timestamps)
    },

    /** Delete a sent message for everyone. Needs native support. */
    async deleteMessage(jid: string, key: { id: string }): Promise<void> {
      await probeEngine(engine)
      if (!engine.sendDeleteMessage) throw nativeMissingError('Message deletion')
      await engine.sendDeleteMessage(dataPath, stripJid(jid), Number(key.id))
    },

    /** Everything optional the installed native build supports. */
    get capabilities() {
      return { ...mediaCaps, ...nativeCaps }
    },

    async groupFetchAllParticipating(): Promise<Record<string, SignalGroup>> {
      const groups = (await engine.listGroups(dataPath)) as SignalGroup[]
      const map: Record<string, SignalGroup> = {}
      for (const g of groups) map[`${g.id}@g.us`] = g
      return map
    },

    async fetchContacts(): Promise<SignalContact[]> {
      return (await engine.listContacts(dataPath)) as SignalContact[]
    },

    async fetchGroups(): Promise<SignalGroup[]> {
      return (await engine.listGroups(dataPath)) as SignalGroup[]
    },

    async fetchProfile(): Promise<SignalProfile | null> {
      try {
        profileCache = await engine.getProfile(dataPath)
        return profileCache
      } catch {
        return profileCache
      }
    },

    async end() {
      closed = true
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      if (readyTimer) {
        clearTimeout(readyTimer)
        readyTimer = null
      }
      try {
        await engine.stopReceiving(dataPath)
      } catch {
        /* ignore */
      }
      emitConnection({ connection: 'close' })
    },

    get user() {
      if (!isLinked) return undefined
      return {
        id: profileCache?.uuid ?? 'linked',
        phoneNumber: profileCache?.phoneNumber ?? null,
      }
    },
  }

  return sock
}
