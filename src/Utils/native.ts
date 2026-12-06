import type { SignalEngine } from '../Engine/types.js'

export function hasNativeDownload(e: SignalEngine): boolean {
  return typeof e.downloadAttachment === 'function'
}

export function hasNativeUpload(e: SignalEngine): boolean {
  return (
    typeof e.sendMessageWithAttachment === 'function' ||
    typeof e.sendGroupMessageWithAttachment === 'function'
  )
}

export function hasNativeTyping(e: SignalEngine): boolean {
  return typeof e.sendTyping === 'function'
}

export function hasNativeReadReceipt(e: SignalEngine): boolean {
  return typeof e.sendReadReceipt === 'function'
}

export function hasNativeDelete(e: SignalEngine): boolean {
  return typeof e.sendDeleteMessage === 'function'
}

export const ATTACHMENT_NATIVE_MISSING = `
Attachment binary transfer is not supported by the current Signal engine.

Once the engine implements downloadAttachment + sendMessageWithAttachment,
@nyxcore/signal-baileys will use them automatically — no API change.
`.trim()

export function nativeMissingError(feature: string): Error {
  const err = new Error(
    `${feature} is not supported by the current Signal engine. ` +
      '@nyxcore/signal-baileys will use it automatically once the engine implements it.'
  )
  ;(err as any).code = 'ERR_SIGNAL_NATIVE_MISSING'
  return err
}
