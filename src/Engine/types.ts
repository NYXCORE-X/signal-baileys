/**
 * The engine contract.
 *
 * An engine does the actual Signal work: provisioning, the encrypted connection,
 * sending and receiving. `makeSignalSocket` only talks to this interface, so you can
 * plug in the built-in default, or your own engine (the default is the signal-cli engine):
 *
 *   makeSignalSocket({ auth: state, engine: myEngine })
 *
 * Required methods must exist. Optional methods unlock extra features automatically
 * (see `sock.capabilities`).
 */

export interface EngineMessage {
  text?: string | null
  senderUuid?: string
  groupId?: string | null
  timestamp?: number
  isReaction?: boolean
  reactionEmoji?: string
  reactionTargetTimestamp?: number
  isQueueEmpty?: boolean
  attachments?: Array<{
    contentType?: string
    fileName?: string | null
    size?: number | null
    [extra: string]: unknown
  }>
  [extra: string]: unknown
}

export interface SignalEngine {
  readonly name: string

  // --- linking / registration ---
  /** Start linking as a secondary device. Resolves with the provisioning URL (sgnl://...) to show as a QR. */
  link(dataPath: string, deviceName: string): Promise<string>
  /** Wait until the user scanned the QR and linking is complete. */
  finishLink(dataPath: string): Promise<void>
  /** Primary registration by SMS / voice (optional). */
  register?(dataPath: string, phoneNumber: string, useVoice: boolean): Promise<void>
  confirmRegistration?(dataPath: string, code: string): Promise<void>

  // --- receiving ---
  /** Resolves when the stream ends; rejects on error. Call `onMessage` for each envelope. */
  receiveMessages(dataPath: string, onMessage: (msg: EngineMessage) => void): Promise<void>
  stopReceiving(dataPath: string): Promise<void>

  // --- sending ---
  sendMessage(dataPath: string, recipientUuid: string, text: string): Promise<{ timestamp?: number } | void>
  sendGroupMessage(dataPath: string, groupId: string, text: string): Promise<{ timestamp?: number } | void>
  sendReaction(dataPath: string, recipientUuid: string, emoji: string, targetTimestamp: number): Promise<void>

  // --- account data ---
  getProfile(dataPath: string): Promise<{ uuid: string; phoneNumber?: string | null }>
  listContacts(dataPath: string): Promise<Array<{ uuid: string; phoneNumber?: string | null; name?: string | null }>>
  listGroups(dataPath: string): Promise<Array<{ id: string; name: string; description?: string | null; membersCount: number }>>

  // --- optional features ---
  downloadAttachment?(dataPath: string, attachment: Record<string, unknown>): Promise<Uint8Array>
  sendMessageWithAttachment?(
    dataPath: string,
    recipientUuid: string,
    text: string | null,
    filePath: string,
    contentType?: string
  ): Promise<{ timestamp: number }>
  sendGroupMessageWithAttachment?(
    dataPath: string,
    groupId: string,
    text: string | null,
    filePath: string,
    contentType?: string
  ): Promise<{ timestamp: number }>
  sendTyping?(dataPath: string, recipient: string, started: boolean): Promise<void>
  sendReadReceipt?(dataPath: string, sender: string, timestamps: number[]): Promise<void>
  sendDeleteMessage?(dataPath: string, recipient: string, targetTimestamp: number): Promise<void>
}
