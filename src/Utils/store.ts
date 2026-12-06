import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SignalContact, SignalGroup, SignalMessage } from '../types.js'

type EvLike = { on(event: any, listener: (...args: any[]) => void): unknown }

export interface InMemoryStoreOptions {
  /** Keep at most this many messages per chat (default 500). */
  maxMessagesPerChat?: number
}

/**
 * Baileys-style in-memory store: remembers messages, contacts and groups seen on the socket.
 *
 *   const store = makeInMemoryStore()
 *   store.bind(sock.ev)
 *   await store.readFromFile('./store.json')   // optional persistence
 *   setInterval(() => store.writeToFile('./store.json'), 30_000)
 */
export function makeInMemoryStore(opts: InMemoryStoreOptions = {}) {
  const max = opts.maxMessagesPerChat ?? 500
  const messages = new Map<string, SignalMessage[]>()
  const contacts = new Map<string, SignalContact>()
  const groups = new Map<string, SignalGroup>()

  function addMessage(m: SignalMessage) {
    const jid = m.key.remoteJid
    const list = messages.get(jid) ?? []
    if (list.some((x) => x.key.id === m.key.id && x.senderUuid === m.senderUuid && !!x.isReaction === !!m.isReaction && x.message?.conversation === m.message?.conversation)) return
    list.push(m)
    if (list.length > max) list.splice(0, list.length - max)
    messages.set(jid, list)
  }

  return {
    messages,
    contacts,
    groups,

    bind(ev: EvLike) {
      ev.on('messages.upsert', (msgs: SignalMessage[]) => msgs.forEach(addMessage))
      ev.on('contacts.upsert', (list: SignalContact[]) => list.forEach((c) => contacts.set(c.uuid, c)))
      ev.on('groups.upsert', (list: SignalGroup[]) => list.forEach((g) => groups.set(g.id, g)))
    },

    /** Last `count` messages of a chat (oldest first). */
    loadMessages(jid: string, count = 25): SignalMessage[] {
      return (messages.get(jid) ?? []).slice(-count)
    },

    getMessage(jid: string, id: string): SignalMessage | undefined {
      return (messages.get(jid) ?? []).find((m) => m.key.id === id)
    },

    toJSON() {
      return {
        messages: Object.fromEntries(messages),
        contacts: [...contacts.values()],
        groups: [...groups.values()],
      }
    },

    fromJSON(data: any) {
      for (const [jid, list] of Object.entries<SignalMessage[]>(data?.messages ?? {})) messages.set(jid, list.slice(-max))
      for (const c of data?.contacts ?? []) contacts.set(c.uuid, c)
      for (const g of data?.groups ?? []) groups.set(g.id, g)
    },

    async writeToFile(path: string) {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, JSON.stringify(this.toJSON()), 'utf8')
    },

    async readFromFile(path: string) {
      try {
        this.fromJSON(JSON.parse(await readFile(path, 'utf8')))
      } catch {
        /* no file yet, or unreadable: start empty */
      }
    },
  }
}

export type InMemoryStore = ReturnType<typeof makeInMemoryStore>
