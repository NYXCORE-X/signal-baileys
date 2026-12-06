import type { SignalMessage } from '../types.js'

export type SignalContentType =
  | 'conversation'
  | 'extendedTextMessage'
  | 'imageMessage'
  | 'videoMessage'
  | 'audioMessage'
  | 'documentMessage'
  | 'reactionMessage'

const CONTENT_KEYS: SignalContentType[] = [
  'conversation',
  'extendedTextMessage',
  'imageMessage',
  'videoMessage',
  'audioMessage',
  'documentMessage',
  'reactionMessage',
]

/** Which kind of content a message carries (Baileys `getContentType`). */
export function getContentType(message: SignalMessage['message']): SignalContentType | undefined {
  if (!message) return undefined
  return CONTENT_KEYS.find((k) => message[k] !== undefined && message[k] !== null)
}

/** Plain text of a message, if it has any (text, extended text, or media caption). */
export function extractMessageText(msg: SignalMessage): string | undefined {
  const m = msg.message
  if (!m) return undefined
  return (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    m.videoMessage?.caption ??
    m.documentMessage?.caption ??
    undefined
  )
}

export function isMediaMessage(msg: SignalMessage): boolean {
  const t = getContentType(msg.message)
  return (
    t === 'imageMessage' || t === 'videoMessage' || t === 'audioMessage' || t === 'documentMessage'
  )
}
