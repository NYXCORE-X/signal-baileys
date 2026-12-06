export { makeSignalSocket } from './Socket/index.js'
export type { SignalSocket } from './Socket/index.js'

export { useMultiFileAuthState, useRedisAuthState, resolveAuthPath } from './Utils/auth.js'
export type { AuthMeta } from './Utils/auth.js'
export { makeLogger } from './Utils/logger.js'
export { printQRToTerminal, isProvisioningUrl } from './Utils/qr.js'
export {
  downloadMediaMessage,
  downloadAttachment,
  sendMediaMessage,
  saveMediaToFile,
} from './Utils/media.js'

export type {
  SignalSocketConfig,
  SignalAuthState,
  AuthStateProvider,
  SignalMessage,
  SignalContact,
  SignalGroup,
  SignalProfile,
  SignalAttachment,
  ConnectionUpdate,
  ConnectionState,
  SignalEventMap,
  SignalEvent,
  AnyMessageContent,
  MediaUploadData,
  MediaMessageFields,
} from './types.js'

export {
  isJidGroup,
  isJidUser,
  jidToId,
  jidNormalizedUser,
  jidDecode,
  toUserJid,
  toGroupJid,
} from './Utils/jid.js'
export { getContentType, extractMessageText, isMediaMessage } from './Utils/messages.js'
export type { SignalContentType } from './Utils/messages.js'

export type { SignalEngine, EngineMessage } from './Engine/types.js'
export { createDefaultEngine } from './Engine/default.js'

export { makeInMemoryStore } from './Utils/store.js'
export type { InMemoryStore, InMemoryStoreOptions } from './Utils/store.js'
export { createCommandRouter, parseArgs } from './Utils/commands.js'
export type { Command, CommandContext, CommandRouterOptions } from './Utils/commands.js'
export { createSignalCliEngine, signalCliVersion, looksLikeGroupId, SignalCliError } from './Engine/signalcli.js'
export type { SignalCliEngineOptions } from './Engine/signalcli.js'
export { installSignalCli } from './Utils/install-signal-cli.js'
export type { InstallSignalCliOptions } from './Utils/install-signal-cli.js'
