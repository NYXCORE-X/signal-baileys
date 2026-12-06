<div align="center">

# NYXCORE Signal Baileys

**A Baileys-style Signal library for Node.js, built for bots.**

`@nyxcore/signal-baileys` · TypeScript · QR linking · End-to-end encrypted · MIT

</div>

NYXCORE Signal Baileys brings the [Baileys](https://github.com/WhiskeySockets/Baileys) developer experience to **Signal**: `makeSignalSocket`, `sock.ev`, `sendMessage`, a multi-file auth state, and the same event-driven style you already use for WhatsApp bots. Link it as a device, listen for messages, reply, react, talk to groups.

It is unofficial and not affiliated with or endorsed by Signal. Use it responsibly: no spam, no stalkerware, no bulk unsolicited messaging.

> [!NOTE]
> Same family as [NYXCORE Baileys](https://github.com/NYXCORE-X/NYXCORE-BAILEY) for WhatsApp. If you know one, you already know the other.

## What you get

| Area | Status |
|---|---|
| **Linking** | Link as a secondary device with a QR code, rendered right in your terminal. Sessions are restored on restart. |
| **Messaging** | Send and receive text, in direct chats and groups. |
| **Reactions** | Send and receive emoji reactions. |
| **Groups & contacts** | List groups and contacts, send to any group. |
| **Reliability** | Auto-reconnect with exponential backoff and a Baileys-style multi-file auth state. |
| **Registration** | Register a primary number by SMS or voice call. |
| **Storage** | Multi-file auth, plus optional Redis for multi-instance metadata. |
| **Command router** | `createCommandRouter`: prefixes, aliases, quoted args, cooldowns, owner-only, group-only / DM-only, auto help text. |
| **Waiting for replies** | `waitForMessage`, `waitForReply`, `waitForReaction`: build conversations and quizzes in a few lines. |
| **Message store** | `makeInMemoryStore`: remembers messages, contacts and groups; saves to and loads from a file. |
| **Safe sending** | `sendQueued` (per-chat queue with gaps) and `sendBulk`. Duplicate incoming messages are dropped for you. |
| **Health check** | `sock.diagnose()` tells you if you are connected and what looks wrong. |
| **Engine: signal-cli** | Talks to Signal through [signal-cli](https://github.com/AsamK/signal-cli) over JSON-RPC. One-call installer included. See [docs/SIGNAL-CLI.md](docs/SIGNAL-CLI.md). |
| **Pluggable engine** | The socket runs on a small `SignalEngine` interface. Bring your own engine with `makeSignalSocket({ engine })`. See [docs/ENGINE.md](docs/ENGINE.md). |
| **Helpers** | Baileys-style JID and message helpers: `jidNormalizedUser`, `isJidGroup`, `getContentType`, `extractMessageText`. |
| **Media** | `sendMessage` with `image` / `video` / `audio` / `document`, and `downloadMediaMessage`. See [Media](#media). |
| **Typing, read receipts, delete** | `sock.sendTyping`, `sock.readMessages`, `sock.deleteMessage`. Supported by the signal-cli engine. |

## Install

```bash
npm install @nyxcore/signal-baileys
npm install qrcode   # optional: nicer terminal QR
```

You also need **signal-cli** next to your bot. On Linux x86_64 the library can download it for you:

```ts
import { installSignalCli } from '@nyxcore/signal-baileys'
await installSignalCli({ dir: './data/bin' }) // single-file build, no Java needed
```

Other systems, hosting notes and `SIGNAL_CLI_PATH` are in [docs/SIGNAL-CLI.md](docs/SIGNAL-CLI.md).

Node 20+.

## Quick start

```ts
import { makeSignalSocket, useMultiFileAuthState } from '@nyxcore/signal-baileys'

const { state, saveCreds } = await useMultiFileAuthState('./signal-data')

const sock = makeSignalSocket({
  auth: state,
  deviceName: 'My Bot',
  printQRInTerminal: true, // scan with Signal → Settings → Linked devices
})

sock.ev.on('creds.update', saveCreds)

sock.ev.on('connection.update', ({ connection }) => {
  if (connection === 'open') console.log('online as', sock.user)
})

sock.ev.on('messages.upsert', async (msgs) => {
  for (const m of msgs) {
    if (m.key.fromMe) continue
    const text = m.message?.conversation
    if (text?.toLowerCase() === 'ping') {
      await sock.sendMessage(m.key.remoteJid, { text: 'pong' })
    }
  }
})

await sock.connect()
```

The first run prints a QR code. After you scan it, the session is saved and the next run connects on its own.

## Bot toolkit

```ts
import { createCommandRouter, makeInMemoryStore } from '@nyxcore/signal-baileys'

// commands
const router = createCommandRouter(sock, { prefix: '!', owners: ['your-uuid'], cooldownMs: 1500 })
router
  .command({ name: 'ping', run: (c) => c.reply('pong') })
  .command({ name: 'say', aliases: ['echo'], usage: '<text>', run: (c) => c.reply(c.text) })
  .command({ name: 'restart', ownerOnly: true, run: (c) => c.reply('restarting…') })
  .command({ name: 'help', run: (c) => c.reply(router.helpText()) })
  .bind()

// conversations
await sock.sendMessage(jid, { text: 'What is your name?' })
const answer = await sock.waitForReply(jid, senderUuid, { timeout: 20_000 }) // { text, message } | null

const sent = await sock.sendMessage(jid, { text: 'React with 🔥' })
const reaction = await sock.waitForReaction({ id: String(sent.timestamp) }, { emoji: '🔥', timeout: 15_000 })

// remember things
const store = makeInMemoryStore({ maxMessagesPerChat: 500 })
store.bind(sock.ev)
await store.readFromFile('./store.json')
setInterval(() => store.writeToFile('./store.json'), 30_000)
store.loadMessages(jid, 20)

// gentle sending
await sock.sendQueued(jid, { text: 'one' })          // waits its turn, ~700ms gap per chat
await sock.sendBulk([jid1, jid2], { text: 'Hello' }, { delay: 2500 })

// health
console.log(sock.diagnose()) // { connected, engine, capabilities, problems, healthy, ... }
```

Command handlers can be async, and a command that throws never crashes the bot (use `onError` to customise).

## Bring your own engine

```ts
const sock = makeSignalSocket({ auth: state, engine: myEngine })
```

The default engine drives signal-cli. If you pass your own engine, signal-cli is not needed. The contract and a roadmap for building a full engine from scratch are in [docs/ENGINE.md](docs/ENGINE.md).

## Messages & reactions

```ts
// text
await sock.sendMessage(jid, { text: 'hello' })

// group (jid ends with @g.us)
const groups = await sock.fetchGroups()
await sock.sendMessage(`${groups[0].id}@g.us`, { text: 'hello group' })

// react to a message (the key id is the message timestamp)
await sock.sendMessage(jid, {
  react: { text: '🔥', key: { id: String(msg.messageTimestamp) } },
})
```

Incoming reactions arrive on `messages.upsert` with `msg.isReaction === true` and the emoji in `msg.message.reactionMessage.text`.

## Reconnect & helpers

```ts
const sock = makeSignalSocket({
  auth: state,
  autoReconnect: true,      // default
  reconnectDelayMs: 2000,   // backoff base, capped at 60s
  maxReconnectAttempts: 10, // 0 = never give up
})

import { jidNormalizedUser, isJidGroup, extractMessageText, getContentType } from '@nyxcore/signal-baileys'

console.log(sock.capabilities) // { download, upload, typing, readReceipts, delete }
```

While reconnecting you get `connection: 'connecting'`; when it works again, `connection: 'open'`. If it gives up, you get `connection: 'close'` with `lastDisconnect`.

## Media

```ts
// send
await sock.sendMessage(jid, { image: { url: './photo.jpg' }, caption: 'hello' })
await sock.sendMessage(jid, {
  document: { url: './report.pdf', fileName: 'report.pdf', mimetype: 'application/pdf' },
})

// receive
sock.ev.on('messages.upsert', async (msgs) => {
  for (const m of msgs) {
    if (!m.attachments?.length) continue
    try {
      const buf = await sock.downloadMediaMessage(m)
      await writeFile(`./inbox/${m.attachments[0].fileName ?? 'file'}`, buf)
    } catch (e: any) {
      console.log('Could not download', m.attachments[0].fileName, e.message)
    }
  }
})
```

> [!NOTE]
> Sending and downloading files go through signal-cli. If you plug in a different engine that cannot transfer files, these calls throw `ERR_SIGNAL_ATTACHMENT_NATIVE_MISSING`. Check `sock.capabilities` to see what your engine supports.

## Registering a primary number

```ts
const sock = makeSignalSocket({
  auth: state,
  registration: { phoneNumber: '+15551234567', useVoice: false },
})

await sock.connect() // sends the SMS (or voice call)
await sock.confirmRegistration('123-456')
```

## Redis auth (metadata)

```ts
import { useRedisAuthState, makeSignalSocket } from '@nyxcore/signal-baileys'

const { state } = await useRedisAuthState({
  dataPath: './signal-data',
  redisUrl: process.env.REDIS_URL!,
})
```

Encryption keys always stay on local disk. Redis only holds link metadata (linked flag, phone number, uuid), which is handy when several instances share one account record.

## Examples

```bash
npm run example:link       # link a device with a QR code
npm run example:bot        # ping / groups / reactions bot
npm run example:commands   # command router + store + waitForReply
npm run example:register   # register a primary number
```

## Events

| Event | Payload |
|---|---|
| `connection.update` | `{ connection, qr?, lastDisconnect?, isNewLogin?, registrationCodeRequired? }` |
| `messages.upsert` | `(messages, 'notify')` |
| `contacts.upsert` | contacts list |
| `groups.upsert` | groups list |
| `creds.update` | fired after linking or registering, save your creds here |

## License & credits

MIT for this package, see [LICENSE](LICENSE). Built by [NYXCORE-X](https://github.com/NYXCORE-X), with API design inspired by [Baileys](https://github.com/WhiskeySockets/Baileys).

The default engine runs [signal-cli](https://github.com/AsamK/signal-cli) as a separate program. signal-cli is licensed GPL-3.0; that license covers signal-cli itself. Check the licenses of anything else you install.

---

<div align="center">

Built by [NYXCORE-X](https://github.com/NYXCORE-X)

</div>
