import { createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto'
import { BlockList, isIP } from 'node:net'
import { join } from 'node:path'
import { isCharacterId, resolveCharacter } from './bot-character.js'
import { isAvatarImage, isTint } from './bot-fields.js'
import type { Bot, BotAvatar } from './bots.js'
import { ConnectorError } from './connectors.js'
import type { InviteRefusal } from './friend-invite.js'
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

export const FRIEND_KEY = 'friend-identity'
export const DEFAULT_RANGES = ['10.156.0.0/16']
export const FRIENDS_MAX = 50, CARD_BOTS = 20, BOT_NAME_CHARS = 40, AVATAR_PART_MAX = 64, CARD_BYTES = 200_000
const BOT_ID = /^[\w-]{1,64}$/

const friendsPath = (paths: VaultPaths) => join(paths.cache, 'friends.json')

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

export const wireName = (value: unknown): string => typeof value === 'string' ? [...value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, BOT_NAME_CHARS).join('') : ''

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

export function keepFriend(paths: VaultPaths, from: Pick<Friend, 'key' | 'bot' | 'owner'>, status: FriendStatus): Promise<Friend | InviteRefusal> {
  return changeFriends(paths, (friends, all) => {
    const id = fingerprint(from.key), same = friends.find(one => one.id === id)
    if (same?.status === 'blocked') return { refused: 'That friend is blocked.', reason: 'blocked' }
    if (same) { same.status = status === 'active' ? 'active' : same.status; return same }
    if (friends.length >= FRIENDS_MAX) return { refused: `At most ${FRIENDS_MAX} friends.`, reason: 'full' }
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
  if (isAvatarImage(one['image'])) return { image: one['image'] }
  if (isTint(one['tint'])) return { tint: one['tint'] }
  if (isCharacterId(one['character'])) return { character: one['character'] }
  const parts = ['body', 'face', 'accessory', 'palette'].map(key => one[key])
  return parts.every(part => Number.isInteger(part) && (part as number) >= 0 && (part as number) < AVATAR_PART_MAX) ? { body: parts[0] as number, face: parts[1] as number, accessory: parts[2] as number, palette: parts[3] as number } : undefined
}

export function cardFor(friend: Pick<Friend, 'shows' | 'scopes'>, bots: readonly Pick<Bot, 'id' | 'name' | 'primary' | 'avatar'>[], box?: string): FriendCard {
  return { ...box ? { box } : {}, bots: shownTo(friend, bots).slice(0, CARD_BOTS).map(bot => ({ id: bot.id, name: wireName(bot.name), ...bot.primary ? { lead: true as const } : {}, avatar: wireAvatar(bot.avatar) ?? { character: resolveCharacter(bot.id, bot.avatar) } })), scopes: friend.scopes.includes('work') ? ['work'] : [] }
}

export function readFriendCard(value: unknown): FriendCard | undefined {
  const { bots, scopes, box } = (value ?? {}) as { bots?: unknown; scopes?: unknown; box?: unknown }
  if (!Array.isArray(bots) || bots.length > CARD_BOTS || !Array.isArray(scopes) || JSON.stringify(value).length > CARD_BYTES) return undefined
  const read: FriendBot[] = []
  for (const one of bots as Record<string, unknown>[]) {
    const id = one?.['id'], name = wireName(one?.['name']), avatar = wireAvatar(one?.['avatar'])
    if (typeof id !== 'string' || !BOT_ID.test(id) || !name || read.some(bot => bot.id === id)) return undefined
    read.push({ id, name, ...one['lead'] === true && !read.some(bot => bot.lead) ? { lead: true as const } : {}, ...avatar ? { avatar } : {} })
  }
  return { ...typeof box === 'string' && Buffer.from(box, 'base64url').length === 32 ? { box } : {}, bots: read, scopes: scopes.includes('work') ? ['work'] : [] }
}
