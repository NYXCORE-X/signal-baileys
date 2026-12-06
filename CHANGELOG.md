# Changelog

## 0.5.0 — a real engine

- **New default engine: signal-cli.** `createSignalCliEngine()` drives signal-cli over JSON-RPC: device linking (QR), receiving, text, groups, reactions, typing, read receipts, delete, file send and download, contacts, groups,, and primary registration. All of it is tested against a simulated signal-cli; it has not been verified against the real Signal service yet.
- `installSignalCli({ dir })` downloads the single-file Linux build of signal-cli for you; `signalCliVersion()` checks an install.
- Removed the `@milady/signal-native` dependency, which does not exist on npm and meant the library could not connect before.
- Fix: after a reconnect the connection now reports `open` once the receive loop is healthy, not only after the next message arrives.
- docs/SIGNAL-CLI.md
- 29 tests, including end-to-end tests against a fake signal-cli.

## 0.4.0

- `createCommandRouter`: prefix commands with aliases, quoted args, cooldowns, owner-only, group-only / DM-only, `helpText()`
- `sock.waitForMessage`, `sock.waitForReply`, `sock.waitForReaction`
- `makeInMemoryStore`: messages, contacts, groups, file persistence
- `sock.sendQueued`, `sock.sendBulk`, `sock.reply`
- `sock.diagnose()` health report
- Duplicate incoming messages are dropped (`dedupe`, default on)
- Test suite expanded to 11 tests, new `examples/command-bot.ts`

## 0.3.0 — renamed to `@nyxcore/signal-baileys`


- Pluggable engine: `makeSignalSocket({ engine })` with a documented `SignalEngine` interface (`docs/ENGINE.md`); the built-in engine is now an optional dependency and loads lazily
- Auto-reconnect with exponential backoff (`autoReconnect`, `reconnectDelayMs`, `maxReconnectAttempts`)
- Baileys-style helpers: `isJidGroup`, `isJidUser`, `jidNormalizedUser`, `jidDecode`, `getContentType`, `extractMessageText`, `isMediaMessage`
- `sock.sendTyping`, `sock.readMessages`, `sock.deleteMessage` and `sock.capabilities` (activate automatically once the native engine exposes them)
- Fix: `npm run build` failed on dead code in `qr.ts`
- Fix: logger crashed when optional `pino-pretty` was not installed
- Fix: `connect()` after `end()` never restarted receiving
- Fix: auth state `linked` flag is now kept in sync
- Fix: upload file names can no longer escape the temp folder
- CI and npm release workflows
