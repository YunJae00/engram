import { createHash, randomBytes } from 'node:crypto'
import { cleanName } from './bot-fields.js'
import { fingerprint, type Identity } from './friends.js'

export interface LinkBody { v: number; kind: 'invite' | 'reply'; person: string; bot: string; key: string; token: string; expires: string; wire: string }
export interface OpenedLink extends LinkBody { id: string; form?: typeof CODE_FORM }
export type InviteReason = 'expired' | 'damaged' | 'own' | 'used' | 'unknown_reply' | 'version' | 'blocked' | 'unreachable' | 'not_invite' | 'full' | 'no_key'
export const INVITE_REASONS: readonly InviteReason[] = ['expired', 'damaged', 'own', 'used', 'unknown_reply', 'version', 'blocked', 'unreachable', 'not_invite', 'full', 'no_key']
export type InviteRefusal = { refused: string; reason: InviteReason }

export const LINK_SCHEMES = ['openus', 'engram'], FRIEND_LINK = `${LINK_SCHEMES[0]}://friend/`
const LINK_START = new RegExp(`^(?:${LINK_SCHEMES.join('|')})://friend/`)
export const isFriendLink = (text: string): boolean => LINK_START.test(text)
export const LINK_VERSION = 2, CODE_FORM = 1, LINK_CHARS = 1_500, PASTE_CHARS = 4_000, INVITE_MINUTES = 30
export const LINK_TEXT = new RegExp(`(?:${LINK_SCHEMES.join('|')})://friend/[\\w-]+(?:\\.[\\w-]+)?`, 'g')

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const CODE_START = 'OP0', CODE_END = '0', TOKEN_BYTES = 9, KEY_BYTES = 32, SUM_BYTES = 4
const CODE_TEXT = new RegExp(`${CODE_START}([${B58}\\s]*)(${CODE_END})?`, 'g')

const REFUSED: Record<'expired' | 'damaged' | 'version' | 'not_invite', string> = {
  expired: 'The link has expired.',
  damaged: 'The link is damaged.',
  version: 'The link was made by another version of the app.',
  not_invite: 'Not a friend link.',
}
const refusal = (reason: keyof typeof REFUSED): InviteRefusal => ({ refused: REFUSED[reason], reason })

const sum = (bytes: Buffer) => createHash('sha256').update(bytes).digest().subarray(0, SUM_BYTES)
const check = (encoded: string) => createHash('sha256').update(encoded).digest().subarray(0, 4).toString('base64url')

function toBase58(bytes: Buffer): string {
  let n = BigInt(`0x${bytes.toString('hex') || '0'}`), out = ''
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n }
  return out
}

function fromBase58(text: string): Buffer {
  let n = 0n
  for (const char of text) n = n * 58n + BigInt(B58.indexOf(char))
  const hex = n.toString(16)
  return Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex')
}

export const newToken = (): string => randomBytes(TOKEN_BYTES).toString('base64url')

const sized = (text: string) => { const bytes = Buffer.from(cleanName(text)); return Buffer.concat([Buffer.from([bytes.length]), bytes]) }

export function makeCode(me: Pick<Identity, 'key'>, body: Omit<LinkBody, 'v' | 'key'>): string {
  const packed = body.wire !== '' && Buffer.from(body.wire, 'base64url').toString('base64url') === body.wire
  const head = Buffer.alloc(5)
  head[0] = CODE_FORM << 4 | (body.kind === 'reply' ? 1 : 0) | (packed ? 2 : 0)
  head.writeUInt32BE(Math.floor(Date.parse(body.expires) / 1_000), 1)
  const bytes = Buffer.concat([head, Buffer.from(body.token, 'base64url'), Buffer.from(me.key, 'base64url'), sized(body.person), sized(body.bot), Buffer.from(body.wire, packed ? 'base64url' : 'utf8')])
  return `${CODE_START}${toBase58(Buffer.concat([bytes, sum(bytes)]))}${CODE_END}`
}

export const codeLink = (code: string): string => `${FRIEND_LINK}${code}`
export const shownCode = (link: string): string => link.startsWith(`${FRIEND_LINK}${CODE_START}`) ? link.slice(FRIEND_LINK.length) : link

export function makeLink(me: Pick<Identity, 'key'>, body: Omit<LinkBody, 'v' | 'key'>): string {
  const encoded = Buffer.from(`${JSON.stringify([LINK_VERSION, body.kind === 'invite' ? 'i' : 'r', body.person, body.bot, me.key, body.token, Math.floor(Date.parse(body.expires) / 1_000)])}\n${body.wire}`).toString('base64url')
  return `${FRIEND_LINK}${encoded}.${check(encoded)}`
}

type Read = OpenedLink | 'version' | undefined

function fromCode(code: string): Read {
  if (!code.endsWith(CODE_END)) return undefined
  const all = fromBase58(code.slice(CODE_START.length, -CODE_END.length))
  const bytes = all.subarray(0, -SUM_BYTES)
  if (all.length < SUM_BYTES + 5 || !sum(bytes).equals(all.subarray(-SUM_BYTES))) return undefined
  if (bytes[0]! >> 4 !== CODE_FORM) return 'version'
  let at = 5 + TOKEN_BYTES + KEY_BYTES
  const field = () => { const size = bytes[at] ?? 0, text = bytes.subarray(at + 1, at + 1 + size); at += 1 + size; return text }
  const person = field().toString('utf8'), bot = field().toString('utf8')
  if (at > bytes.length) return undefined
  const key = bytes.subarray(5 + TOKEN_BYTES, 5 + TOKEN_BYTES + KEY_BYTES).toString('base64url'), wire = bytes.subarray(at)
  return { v: LINK_VERSION, kind: bytes[0]! & 1 ? 'reply' : 'invite', person: cleanName(person), bot: cleanName(bot), key, token: bytes.subarray(5, 5 + TOKEN_BYTES).toString('base64url'), expires: new Date(bytes.readUInt32BE(1) * 1_000).toISOString(), wire: bytes[0]! & 2 ? wire.toString('base64url') : wire.toString('utf8'), id: fingerprint(key), form: CODE_FORM }
}

function fromLink(link: string): Read {
  const [encoded = '', given = '', ...extra] = link.replace(LINK_START, '').split('.')
  if (extra.length || given !== check(encoded)) return undefined
  const text = Buffer.from(encoded, 'base64url').toString('utf8'), cut = text.indexOf('\n')
  let raw: unknown
  try { raw = JSON.parse(text.slice(0, cut)) } catch { return undefined }
  if (cut < 0 || !Array.isArray(raw)) return undefined
  const [v, k, person, bot, key, token, e] = raw as unknown[]
  if (v !== LINK_VERSION) return 'version'
  if (![person, bot, key, token].every(one => typeof one === 'string') || (k !== 'i' && k !== 'r') || typeof e !== 'number' || Buffer.from(key as string, 'base64url').length !== KEY_BYTES) return undefined
  return { v: LINK_VERSION, kind: k === 'i' ? 'invite' : 'reply', person: cleanName(person), bot: cleanName(bot), key: key as string, token: token as string, expires: new Date(e * 1_000).toISOString(), wire: text.slice(cut + 1), id: fingerprint(key as string) }
}

function found(text: string): ({ code: string } | { link: string })[] {
  const codes = [...text.matchAll(CODE_TEXT)].map(match => [match.index, { code: `${CODE_START}${match[1]!.replace(/\s/g, '')}${match[2] ?? ''}` }] as const)
  const links = [...text.matchAll(LINK_TEXT)].filter(match => !match[0].replace(LINK_START, '').startsWith(CODE_START)).map(match => [match.index, { link: match[0] }] as const)
  return [...codes, ...links].sort((a, b) => a[0] - b[0]).map(pair => pair[1])
}

export const invitesIn = (text: string): string[] => found(text).map(one => 'link' in one ? one.link : one.code)

export function readInvite(text: string, now: Date): OpenedLink | InviteRefusal {
  const candidates = text.length > PASTE_CHARS ? [] : found(text)
  if (!candidates.length) return refusal('not_invite')
  const read = candidates.map(one => 'link' in one ? fromLink(one.link) : fromCode(one.code)).find(one => one !== undefined)
  if (!read) return refusal('damaged')
  if (read === 'version') return refusal('version')
  return Date.parse(read.expires) > now.getTime() ? read : refusal('expired')
}

const linksIn = (text: string): string[] => text.match(LINK_TEXT) ?? []

export function withMadeLinks(answer: string, observations: string[], said: string): string {
  const made = [...new Set(observations.flatMap(linksIn))].filter(link => !said.includes(link))
  const missing = made.filter(link => !linksIn(answer).includes(link))
  if (!missing.length) return answer
  const replaced = answer.replace(LINK_TEXT, link => made.includes(link) || said.includes(link) ? link : missing.shift() ?? '')
  return [replaced.trim(), ...missing].filter(Boolean).join('\n\n')
}
