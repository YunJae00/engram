import { createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto'
import { BlockList, isIP } from 'node:net'
import { join } from 'node:path'
import { isCharacterId, resolveCharacter } from './bot-character.js'
import type { Bot, BotAvatar } from './bots.js'
import { ConnectorError } from './connectors.js'
import { changeRecordFile, readRecordFile } from './record-file.js'
import type { VaultPaths } from './vault.js'

export interface FriendSecrets {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

export interface Identity { key: string; id: string; box: string; sign(data: string): string; agree(box: string): Buffer | undefined }

export type FriendStatus = 'pending' | 'active' | 'blocked'
export interface FriendBot { id: string; name: string; lead?: true; avatar?: BotAvatar }
export interface FriendCard { bots: FriendBot[]; scopes: 'work'[]; box?: string }
export interface Friend { id: string; key: string; name: string; bot: string; owner: string; status: FriendStatus; scopes: 'work'[]; addedAt: string; link?: string; seen?: string; day?: { date: string; asked: number; bytes?: number }; shows?: string[]; card?: FriendCard }

export interface LinkBody { v: number; kind: 'invite' | 'reply'; person: string; bot: string; key: string; token: string; expires: string; wire: string }
export interface OpenedLink extends LinkBody { id: string }

export const LINK_SCHEMES = ['openus', 'engram'], FRIEND_LINK = `${LINK_SCHEMES[0]}://friend/`
const LINK_START = new RegExp(`^(?:${LINK_SCHEMES.join('|')})://friend/`)
export const isFriendLink = (text: string): boolean => LINK_START.test(text)
export const FRIEND_KEY = 'friend-identity'
export const DEFAULT_RANGES = ['10.156.0.0/16']
export const LINK_VERSION = 2, LINK_CHARS = 1_500, INVITE_MINUTES = 10, FRIENDS_MAX = 50, CARD_BOTS = 20, BOT_NAME_CHARS = 40, AVATAR_PART_MAX = 64
const BOT_ID = /^[\w-]{1,64}$/

const friendsPath = (paths: VaultPaths) => join(paths.cache, 'friends.json')
const base64url = (data: Buffer | string) => Buffer.from(data).toString('base64url')

export const fingerprint = (key: string): string => createHash('sha256').update(Buffer.from(key, 'base64url')).digest('hex')

const publicKey = (key: string): KeyObject | undefined => {
  try { return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }) } catch { return undefined }
}

export function signedBy(key: string, data: string, signature: string): boolean {
  const object = publicKey(key)
  return !!object && Buffer.from(key, 'base64url').length === 32 && verify(null, Buffer.from(data), object, Buffer.from(signature, 'base64url'))
}

const X25519_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex')
const making = new WeakMap<FriendSecrets, Promise<unknown>>()

async function storedKey(secrets: FriendSecrets): Promise<string | 'no_secure_storage'> {
  const stored = await secrets.get(FRIEND_KEY)
  if (stored) return stored
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' })
  const made = JSON.stringify({ x: jwk.x, d: jwk.d })
  try { await secrets.set(FRIEND_KEY, made) } catch (error) {
    if (error instanceof ConnectorError && error.fault === 'no_secure_storage') return 'no_secure_storage'
    throw error
  }
  return made
}

export async function identity(secrets: FriendSecrets, make: boolean): Promise<Identity | 'no_secure_storage' | undefined> {
  let stored: string | undefined
  if (make) {
    const run = (making.get(secrets) ?? Promise.resolve()).then(() => storedKey(secrets))
    making.set(secrets, run.catch(() => undefined))
    stored = await run
    if (stored === 'no_secure_storage') return stored
  } else stored = await secrets.get(FRIEND_KEY)
  if (!stored) return undefined
  const { x, d } = JSON.parse(stored) as { x: string; d: string }
  const own = createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x, d }, format: 'jwk' })
  const boxed = createPrivateKey({ key: Buffer.concat([X25519_PKCS8, createHash('sha256').update(`box\n${d}`).digest()]), format: 'der', type: 'pkcs8' })
  return {
    key: x, id: fingerprint(x), box: createPublicKey(boxed).export({ format: 'jwk' }).x!,
    sign: data => sign(null, Buffer.from(data), own).toString('base64url'),
    agree: box => { try { return diffieHellman({ privateKey: boxed, publicKey: createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: box }, format: 'jwk' }) }) } catch { return undefined } },
  }
}

const check = (encoded: string) => createHash('sha256').update(encoded).digest().subarray(0, 4).toString('base64url')

export function makeLink(me: Pick<Identity, 'key'>, body: Omit<LinkBody, 'v' | 'key'>): string {
  const encoded = base64url(`${JSON.stringify([LINK_VERSION, body.kind === 'invite' ? 'i' : 'r', body.person, body.bot, me.key, body.token, Math.floor(Date.parse(body.expires) / 1_000)])}\n${body.wire}`)
  return `${FRIEND_LINK}${encoded}.${check(encoded)}`
}

export const newToken = (): string => randomBytes(9).toString('base64url')

const LINK_TEXT = new RegExp(`(?:${LINK_SCHEMES.join('|')})://friend/[\\w-]+(?:\\.[\\w-]+)?`, 'g')
const linksIn = (text: string): string[] => text.match(LINK_TEXT) ?? []

export function withMadeLinks(answer: string, observations: string[], said: string): string {
  const made = [...new Set(observations.flatMap(linksIn))].filter(link => !said.includes(link))
  const missing = made.filter(link => !linksIn(answer).includes(link))
  if (!missing.length) return answer
  const text = answer.replace(LINK_TEXT, link => made.includes(link) || said.includes(link) ? link : missing.shift() ?? '')
  return [text.trim(), ...missing].filter(Boolean).join('\n\n')
}

const wireName = (value: unknown): string => typeof value === 'string' ? [...value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, BOT_NAME_CHARS).join('') : ''

export function openLink(link: string, now: Date): OpenedLink | { refused: string } {
  if (link.length > LINK_CHARS) return { refused: 'The link is longer than a friend link can be.' }
  if (!isFriendLink(link)) return { refused: 'Not a friend link.' }
  const [encoded = '', sum = '', ...extra] = link.replace(LINK_START, '').split('.')
  const damaged = { refused: 'The link is damaged.' }
  if (extra.length || sum !== check(encoded)) return damaged
  const text = Buffer.from(encoded, 'base64url').toString('utf8'), cut = text.indexOf('\n')
  let raw: unknown
  try { raw = JSON.parse(text.slice(0, cut)) } catch { return damaged }
  if (cut < 0 || !Array.isArray(raw)) return damaged
  const [v, k, person, bot, key, token, e] = raw as unknown[], wire = text.slice(cut + 1)
  if (v !== LINK_VERSION) return { refused: 'The link was made by another version of the app.' }
  if (![person, bot, key, token].every(field => typeof field === 'string') || (k !== 'i' && k !== 'r') || typeof e !== 'number' || Buffer.from(key as string, 'base64url').length !== 32) return damaged
  if (!(e * 1_000 > now.getTime())) return { refused: 'The link has expired.' }
  return { v: LINK_VERSION, kind: k === 'i' ? 'invite' : 'reply', person: wireName(person), bot: wireName(bot), key: key as string, token: token as string, expires: new Date(e * 1_000).toISOString(), wire, id: fingerprint(key as string) }
}

const isFriend = (value: unknown): value is Friend => {
  const one = value as Friend | null
  return typeof one === 'object' && one !== null && ['id', 'key', 'name', 'bot', 'owner', 'addedAt'].every(field => typeof one[field as keyof Friend] === 'string') && ['pending', 'active', 'blocked'].includes(one.status) && Array.isArray(one.scopes) && fingerprint(one.key) === one.id
}

export interface FriendBook { friends: Friend[]; ranges: string[] }

export async function readFriends(paths: VaultPaths): Promise<FriendBook> {
  const stored = await readRecordFile(friendsPath(paths), 'friends')
  const ranges = stored.rest['ranges']
  return { friends: stored.records.filter(isFriend), ranges: Array.isArray(ranges) && ranges.every(one => typeof one === 'string') ? ranges : DEFAULT_RANGES }
}

export function changeFriends<T>(paths: VaultPaths, work: (friends: Friend[], all: unknown[], rest: Record<string, unknown>) => T): Promise<T> {
  return changeRecordFile(friendsPath(paths), 'friends', stored => work(stored.records.filter(isFriend), stored.records, stored.rest))
}

export function keepFriend(paths: VaultPaths, from: Pick<Friend, 'key' | 'bot' | 'owner'>, status: FriendStatus): Promise<Friend | { refused: string }> {
  return changeFriends(paths, (friends, all) => {
    const id = fingerprint(from.key), same = friends.find(one => one.id === id)
    if (same?.status === 'blocked') return { refused: 'That friend is blocked.' }
    if (same) { same.status = status === 'active' ? 'active' : same.status; return same }
    if (friends.length >= FRIENDS_MAX) return { refused: `At most ${FRIENDS_MAX} friends.` }
    const taken = new Set(friends.map(one => one.name))
    const name = !taken.has(from.bot) ? from.bot : [`${from.bot} (${from.owner})`, `${from.bot} ${friends.length + 1}`].find(one => !taken.has(one))!
    const made: Friend = { id, key: from.key, name, bot: from.bot, owner: from.owner, status, scopes: ['work'], addedAt: new Date().toISOString() }
    all.push(made)
    return made
  })
}

export function allowedAddress(ranges: string[], options: { loopback?: boolean } = {}): (address: string) => boolean {
  const list = new BlockList()
  for (const range of [...ranges, ...options.loopback ? ['127.0.0.0/8', '::1/128'] : []]) {
    const [network = '', prefix = ''] = range.split('/'), family = isIP(network)
    if (family && /^\d+$/.test(prefix)) list.addSubnet(network, Number(prefix), family === 4 ? 'ipv4' : 'ipv6')
  }
  return address => {
    const host = address.replace(/^\[|\]$/g, '').replace(/^::ffff:(?=\d+\.)/i, ''), family = isIP(host)
    return !!family && list.check(host, family === 4 ? 'ipv4' : 'ipv6')
  }
}

export const friendBots = (friend: Pick<Friend, 'bot' | 'card'>): FriendBot[] => friend.card ? friend.card.bots : [{ id: '', name: friend.bot, lead: true }]

export const shownTo = <T extends Pick<Bot, 'id'>>(friend: Pick<Friend, 'shows'>, bots: readonly T[]): T[] => bots.filter(bot => !friend.shows || friend.shows.includes(bot.id))

export const addressedBot = <T extends Pick<Bot, 'id' | 'primary'>>(friend: Pick<Friend, 'shows'>, bots: readonly T[], id?: string): T | undefined => shownTo(friend, bots).find(bot => id ? bot.id === id : bot.primary)


const wireAvatar = (value: unknown): BotAvatar | undefined => {
  const one = value as Record<string, unknown> | null
  if (typeof one !== 'object' || one === null) return undefined
  if (isCharacterId(one['character'])) return { character: one['character'] }
  const parts = ['body', 'face', 'accessory', 'palette'].map(key => one[key])
  return parts.every(part => Number.isInteger(part) && (part as number) >= 0 && (part as number) < AVATAR_PART_MAX) ? { body: parts[0] as number, face: parts[1] as number, accessory: parts[2] as number, palette: parts[3] as number } : undefined
}

export function cardFor(friend: Pick<Friend, 'shows' | 'scopes'>, bots: readonly Pick<Bot, 'id' | 'name' | 'primary' | 'avatar'>[], box?: string): FriendCard {
  return { ...box ? { box } : {}, bots: shownTo(friend, bots).slice(0, CARD_BOTS).map(bot => ({ id: bot.id, name: wireName(bot.name), ...bot.primary ? { lead: true as const } : {}, avatar: wireAvatar(bot.avatar) ?? { character: resolveCharacter(bot.id, bot.avatar) } })), scopes: friend.scopes.includes('work') ? ['work'] : [] }
}

export function readFriendCard(value: unknown): FriendCard | undefined {
  const { bots, scopes, box } = (value ?? {}) as { bots?: unknown; scopes?: unknown; box?: unknown }
  if (!Array.isArray(bots) || bots.length > CARD_BOTS || !Array.isArray(scopes)) return undefined
  const read: FriendBot[] = []
  for (const one of bots as Record<string, unknown>[]) {
    const id = one?.['id'], name = wireName(one?.['name']), avatar = wireAvatar(one?.['avatar'])
    if (typeof id !== 'string' || !BOT_ID.test(id) || !name || read.some(bot => bot.id === id)) return undefined
    read.push({ id, name, ...one['lead'] === true && !read.some(bot => bot.lead) ? { lead: true as const } : {}, ...avatar ? { avatar } : {} })
  }
  return { ...typeof box === 'string' && Buffer.from(box, 'base64url').length === 32 ? { box } : {}, bots: read, scopes: scopes.includes('work') ? ['work'] : [] }
}
