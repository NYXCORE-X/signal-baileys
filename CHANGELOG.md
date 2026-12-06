# Changelog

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
