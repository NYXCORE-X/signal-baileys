/**
 * Baileys-style JID helpers for Signal.
 *   user:  <uuid>@s.signal
 *   group: <groupIdHex>@g.us
 */

export const USER_SUFFIX = '@s.signal'
export const GROUP_SUFFIX = '@g.us'

export function isJidGroup(jid: string | null | undefined): boolean {
  return !!jid && jid.toLowerCase().endsWith(GROUP_SUFFIX)
}

export function isJidUser(jid: string | null | undefined): boolean {
  return !!jid && jid.toLowerCase().endsWith(USER_SUFFIX)
}

/** Strip the suffix and whitespace: "abc@s.signal" -> "abc". */
export function jidToId(jid: string): string {
  return jid.replace(/@s\.signal$/i, '').replace(/@g\.us$/i, '').trim()
}

export function toUserJid(uuid: string): string {
  return `${jidToId(uuid)}${USER_SUFFIX}`
}

export function toGroupJid(groupId: string): string {
  return `${jidToId(groupId)}${GROUP_SUFFIX}`
}

/** Normalise any user/group id into a full JID (groups keep @g.us, everything else becomes @s.signal). */
export function jidNormalizedUser(jid: string): string {
  if (isJidGroup(jid)) return toGroupJid(jid)
  return toUserJid(jid)
}

export function jidDecode(jid: string): { id: string; server: 's.signal' | 'g.us' } | undefined {
  if (isJidGroup(jid)) return { id: jidToId(jid), server: 'g.us' }
  if (isJidUser(jid)) return { id: jidToId(jid), server: 's.signal' }
  return undefined
}
