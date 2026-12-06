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
