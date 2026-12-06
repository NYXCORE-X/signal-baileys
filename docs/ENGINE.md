# Writing your own engine

The default engine already drives signal-cli (see [SIGNAL-CLI.md](SIGNAL-CLI.md)). Read on only if you want to replace it.

`@nyxcore/signal-baileys` is the friendly API (sockets, events, reconnect, helpers).
An **engine** is what really speaks Signal. The socket only talks to the `SignalEngine`
interface in `src/Engine/types.ts`, so you can replace the default engine with your own:

```ts
import { makeSignalSocket, type SignalEngine } from '@nyxcore/signal-baileys'

const engine: SignalEngine = {
  name: 'my-engine',
  link: async (dataPath, deviceName) => 'sgnl://linkdevice?...', // provisioning URL for the QR
  finishLink: async (dataPath) => {},
  receiveMessages: async (dataPath, onMessage) => { /* call onMessage for each envelope */ },
  stopReceiving: async (dataPath) => {},
  sendMessage: async (dataPath, uuid, text) => ({ timestamp: Date.now() }),
  sendGroupMessage: async (dataPath, groupId, text) => ({ timestamp: Date.now() }),
  sendReaction: async (dataPath, uuid, emoji, targetTimestamp) => {},
  getProfile: async (dataPath) => ({ uuid: '...', phoneNumber: '+...' }),
  listContacts: async (dataPath) => [],
  listGroups: async (dataPath) => [],
}

const sock = makeSignalSocket({ auth: state, engine })
```

Optional methods turn features on automatically (`sock.capabilities` shows what is live):
`downloadAttachment`, `sendMessageWithAttachment`, `sendGroupMessageWithAttachment`,
`sendTyping`, `sendReadReceipt`, `sendDeleteMessage`, `register`, `confirmRegistration`.

## Roadmap for a from-scratch engine

Build it on Signal's official `libsignal` (note: AGPL-3.0, which applies to your engine too).
Each milestone ships on its own and works with the socket as soon as it exists.

1. **Link as secondary device.** Provisioning websocket, QR URL, decrypt the provisioning message, register the new device, persist identity keys and prekeys under `dataPath`.
2. **Receive.** Authenticated websocket to the Signal service, decrypt envelopes (1:1 sessions, sealed sender), acknowledge them, map to `EngineMessage`.
3. **Send text.** Sessions and prekey fetch, encrypt per device, send, handle stale-device retries. Includes reactions.
4. **Profile and contacts.** Read from the synced storage / contacts data.
5. **Groups v2.** Group master key handling, group sends, group list.
6. **Attachments.** CDN upload/download with AES-CBC + HMAC digest handling, which unlocks `downloadAttachment` and `sendMessageWithAttachment`.
7. **Receipts, typing, delete.** Small message types that unlock `sendTyping`, `sendReadReceipt`, `sendDeleteMessage`.
8. **Primary registration.** SMS / voice with captcha, last because it is the most fragile.

Test each milestone against a real Signal test account, never against an account you care about.
