import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { allowedAddress, changeFriends, ConnectorError, DEFAULT_RANGES, FRIEND_KEY, FRIEND_LINK, fingerprint, identity, initVault, keepFriend, LINK_CHARS, makeLink, makeCode, newToken, PASTE_CHARS, readInvite, readFriends, withMadeLinks, BOT_NAME_CHARS, CARD_BOTS, CARD_BYTES, readFriendCard, cardFor, friendBots, addressedBot, type FriendSecrets } from '../src/index.js'
import { resolveCharacter } from '../src/bot-character.js'
import { OBSERVATION_CAP } from '../src/agent-prompt.js'
import { tmpVaultRoot } from './helpers.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const secrets = (): FriendSecrets & { kept: Map<string, string> } => {
  const kept = new Map<string, string>()
  return { kept, get: async key => kept.get(key), set: async (key, value) => { kept.set(key, value) }, delete: async key => { kept.delete(key) } }
}
const shop = async () => initVault(await tmpVaultRoot('friends-shop'), { git: false })
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
const body = { kind: 'invite' as const, person: '소담', bot: '톱밥', token: newToken(), expires: later(10), wire: '{"at":["10.156.3.4"]}' }

it('the key is made once, read back the same, and lives only in the store it is given', async () => {
  const paths = await shop(), store = secrets()
  expect(await identity(store, false)).toBeUndefined()
  const first = await identity(store, true), again = await identity(store, true)
  if (!first || first === 'no_secure_storage' || !again || again === 'no_secure_storage') throw new Error('no key')
  expect(again.key).toBe(first.key)
  expect(first.id).toBe(fingerprint(first.key))
  expect([...store.kept.keys()]).toEqual([FRIEND_KEY])
  const secret = JSON.parse(store.kept.get(FRIEND_KEY)!).d as string
  await keepFriend(paths, { key: first.key, bot: '대패', owner: '누리' }, 'active')
  const files = await readdir(paths.cache, { recursive: true })
  for (const file of files) expect((await readFile(join(paths.cache, file)).catch(() => Buffer.alloc(0))).toString('utf8')).not.toContain(secret)
})

it('keys asked for at the same moment from a slow store all come out as the one key that store keeps', async () => {
  const kept = new Map<string, string>(), pause = () => new Promise(done => setTimeout(done, 5))
  const slow: FriendSecrets = { get: async key => { await pause(); return kept.get(key) }, set: async (key, value) => { await pause(); kept.set(key, value) }, delete: async key => { kept.delete(key) } }
  const made = await Promise.all([identity(slow, true), identity(slow, true), identity(slow, true)])
  const keys = made.map(one => one && one !== 'no_secure_storage' ? one.key : '')
  expect(new Set(keys).size).toBe(1)
  expect(JSON.parse(kept.get(FRIEND_KEY)!).x).toBe(keys[0])
})

it('with a store that refuses to seal, no key is made and the fact says why', async () => {
  const refusing: FriendSecrets = { get: async () => undefined, set: async () => { throw new ConnectorError('no_secure_storage') }, delete: async () => undefined }
  expect(await identity(refusing, true)).toBe('no_secure_storage')
})

it('a version 2 link opens with its sender and refuses an expired, changed, other-version or too long one', async () => {
  const store = secrets(), me = await identity(store, true)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const link = makeLink(me, body)
  expect(link.startsWith('openus://friend/')).toBe(true)
  expect(readInvite(link.replace('openus://', 'engram://'), new Date())).toMatchObject({ kind: 'invite', person: '소담', bot: '톱밥', id: me.id })
  expect(readInvite(link.replace('openus://', 'other://'), new Date())).toEqual({ refused: 'Not a friend link.', reason: 'not_invite' })
  expect(link.length).toBeLessThan(LINK_CHARS)
  expect(readInvite(link, new Date())).toMatchObject({ kind: 'invite', person: '소담', bot: '톱밥', id: me.id, token: body.token })
  expect(readInvite(link, new Date(Date.now() + 11 * 60_000))).toEqual({ refused: 'The link has expired.', reason: 'expired' })
  const [encoded, sum] = link.slice(FRIEND_LINK.length).split('.') as [string, string]
  const [head, wire] = Buffer.from(encoded, 'base64url').toString('utf8').split('\n') as [string, string]
  const changed = JSON.parse(head) as unknown[]
  changed[3] = '끌'
  expect(readInvite(`${FRIEND_LINK}${Buffer.from(`${JSON.stringify(changed)}\n${wire}`).toString('base64url')}.${sum}`, new Date())).toEqual({ refused: 'The link is damaged.', reason: 'damaged' })
  const flipped = `${FRIEND_LINK}${encoded.slice(0, 40)}${encoded[40] === 'A' ? 'B' : 'A'}${encoded.slice(41)}.${sum}`
  expect(readInvite(flipped, new Date())).toEqual({ refused: 'The link is damaged.', reason: 'damaged' })
  expect(readInvite(`${link.slice(0, 60)}${link.slice(62)}`, new Date())).toEqual({ refused: 'The link is damaged.', reason: 'damaged' })
  const older = Buffer.from(`${JSON.stringify([1, ...changed.slice(1)])}\n${wire}`).toString('base64url')
  expect(readInvite(`${FRIEND_LINK}${older}.${createHash('sha256').update(older).digest().subarray(0, 4).toString('base64url')}`, new Date())).toEqual({ refused: 'The link was made by another version of the app.', reason: 'version' })
  expect(readInvite(makeLink(me, { ...body, wire: 'x'.repeat(PASTE_CHARS) }), new Date())).toEqual({ refused: 'Not a friend link.', reason: 'not_invite' })
  expect(readInvite('https://example.com/friend', new Date())).toEqual({ refused: 'Not a friend link.', reason: 'not_invite' })
})

it('names from a peer link and a peer card pass the same cap and control-character strip before they are kept', async () => {
  const store = secrets(), me = await identity(store, true)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const loud = `\u0007 ${'나'.repeat(BOT_NAME_CHARS * 3)}\u202e`
  for (const made of [makeLink, makeCode]) expect(readInvite(made(me, { ...body, person: loud, bot: `물결\n\u0000표` }), new Date())).toMatchObject({ person: '나'.repeat(BOT_NAME_CHARS), bot: '물결 표' })
  expect(readFriendCard({ bots: [{ id: 'b1', name: loud }], scopes: [] })?.bots[0]?.name).toBe('나'.repeat(BOT_NAME_CHARS))
})

it('a stored card is the whole truth about the bots a friend shows, so an empty card shows none and never the old single bot', () => {
  expect(friendBots({ bot: '모래', card: { bots: [], scopes: ['work'] } })).toEqual([])
  expect(friendBots({ bot: '모래', card: { bots: [{ id: 'bot-z', name: '자갈' }], scopes: [] } })).toEqual([{ id: 'bot-z', name: '자갈' }])
})

it('a code holds little beyond its offer and names, so a person or a bot can pass it on by hand', async () => {
  const me = await identity(secrets(), true)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const wire = Buffer.alloc(70, 7).toString('base64url')
  const code = makeCode(me, { ...body, person: '소담이네 공방', bot: '톱밥', wire })
  expect(JSON.stringify({ invite: { link: code, validMinutes: 30 } }).length).toBeLessThan(OBSERVATION_CAP)
  const bare = makeCode(me, { ...body, person: '', bot: '', token: newToken(), wire: '' })
  expect(bare.length).toBeLessThanOrEqual(80)
  expect(code.length - bare.length).toBeLessThanOrEqual(Math.ceil((Buffer.byteLength('소담이네 공방톱밥') + 70) * 1.37) + 2)
})

it('a version 2 link copied with one character dropped, doubled or changed is refused as damaged, never read as another link', async () => {
  const me = await identity(secrets(), true)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const link = makeLink(me, { ...body, person: '다온', bot: '솔잎', wire: JSON.stringify({ at: ['10.156.9.9'] }) })
  const start = FRIEND_LINK.length
  for (let at = start; at < link.length; at += 1) {
    const swap = link[at] === 'x' ? 'y' : 'x'
    for (const slip of [link.slice(0, at) + link.slice(at + 1), link.slice(0, at) + link[at] + link.slice(at), link.slice(0, at) + swap + link.slice(at + 1)]) {
      if (slip === link) continue
      expect(readInvite(slip, new Date())).toEqual({ refused: 'The link is damaged.', reason: 'damaged' })
    }
  }
})

it('friends.json keeps records it cannot read, reads the rest, and copies a file that is not JSON before writing over it', async () => {
  const paths = await shop(), store = secrets(), other = secrets()
  const nuri = await identity(store, true), stranger = await identity(other, true)
  if (!nuri || nuri === 'no_secure_storage' || !stranger || stranger === 'no_secure_storage') throw new Error('no key')
  const file = join(paths.cache, 'friends.json')
  expect(await readFriends(paths)).toEqual({ friends: [], ranges: DEFAULT_RANGES })
  const good = { id: nuri.id, key: nuri.key, name: '대패', bot: '대패', owner: '누리', status: 'active', scopes: ['work'], addedAt: new Date().toISOString() }
  const noKey = { ...good, key: undefined }, wrongId = { ...good, key: stranger.key }
  await writeFile(file, JSON.stringify({ friends: [noKey, wrongId, good] }))
  expect((await readFriends(paths)).friends).toEqual([good])
  await changeFriends(paths, friends => { friends[0]!.seen = 'today' })
  expect(JSON.parse(await readFile(file, 'utf8')).friends).toHaveLength(3)
  await writeFile(file, 'not json {')
  expect((await readFriends(paths)).friends).toEqual([])
  await keepFriend(paths, { key: nuri.key, bot: '대패', owner: '누리' }, 'pending')
  const copies = (await readdir(paths.cache)).filter(name => name.startsWith('friends.json.corrupt-'))
  expect(copies).toHaveLength(1)
  expect(await readFile(join(paths.cache, copies[0]!), 'utf8')).toBe('not json {')
})

it('a second friend whose bot has the same name is stored under a name that tells them apart', async () => {
  const paths = await shop()
  const one = await identity(secrets(), true), two = await identity(secrets(), true)
  if (!one || one === 'no_secure_storage' || !two || two === 'no_secure_storage') throw new Error('no key')
  await keepFriend(paths, { key: one.key, bot: '대패', owner: '누리' }, 'active')
  const second = await keepFriend(paths, { key: two.key, bot: '대패', owner: '보람' }, 'active')
  expect(second).toMatchObject({ name: '대패 (보람)', bot: '대패', owner: '보람' })
})

it('the address filter keeps the range and drops the rest; loopback passes only with the loopback input', () => {
  const app = allowedAddress(DEFAULT_RANGES), runner = allowedAddress(DEFAULT_RANGES, { loopback: true })
  expect(['10.156.0.1', '10.156.255.254', '::ffff:10.156.7.7'].every(app)).toBe(true)
  expect(['10.157.0.1', '192.168.0.3', '127.0.0.1', '::1', 'fe80::1', 'abc.local', ''].some(app)).toBe(false)
  expect(['127.0.0.1', '127.0.0.9', '::1'].every(runner)).toBe(true)
  expect(runner('192.168.0.3')).toBe(false)
})

it('a link a tool made always reaches the person exactly, whether the reply dropped it, mangled it or kept it', async () => {
  const store = secrets(), me = await identity(store, true)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const at = new Date(Date.now() + 600_000).toISOString()
  const invite = makeLink(me, { kind: 'invite', person: '다온', bot: '모과', token: newToken(), expires: at, wire: '{"at":["10.156.3.4"]}' })
  const reply = makeLink(me, { kind: 'reply', person: '여름', bot: '자두', token: newToken(), expires: at, wire: '{"at":["10.156.3.9"]}' })
  const made = (link: string) => [JSON.stringify({ accept: { reply: link, from: { name: '모과', owner: '다온' } } })]
  expect(withMadeLinks('자두랑 이어졌어요.', made(reply), `${invite} 받아줘`)).toBe(`자두랑 이어졌어요.\n\n${reply}`)
  expect(withMadeLinks(`이 링크를 다온 님께 돌려주세요.\n${reply.slice(0, -9)}${reply.slice(-8)}`, made(reply), invite)).toBe(`이 링크를 다온 님께 돌려주세요.\n${reply}`)
  expect(withMadeLinks(`보낼 링크예요: ${invite.slice(0, 200)}`, [JSON.stringify({ invite: { link: invite } })], '링크 하나 줘')).toBe(`보낼 링크예요: ${invite}`)
  expect(withMadeLinks(`여기 있어요.\n\n${invite}`, [JSON.stringify({ invite: { link: invite } })], '')).toBe(`여기 있어요.\n\n${invite}`)
})

it('a reply with no link from a tool this turn is left exactly as written, even one quoting the person\'s own link', () => {
  const pasted = `${FRIEND_LINK}abc_DEF-123.xyZ9`
  expect(withMadeLinks('오늘 비가 와요.', ['{"rain":true}'], '날씨 어때?')).toBe('오늘 비가 와요.')
  expect(withMadeLinks(`보내주신 ${pasted} 은 열리지 않았어요.`, ['{"accept":{"refused":"The link is damaged."}}'], `이거 받아 ${pasted}`)).toBe(`보내주신 ${pasted} 은 열리지 않았어요.`)
})

it('a bot list from the wire keeps only plain capped names, safe ids and drawn avatars, and a bad list is dropped whole', () => {
  const long = '가'.repeat(BOT_NAME_CHARS + 10)
  expect(readFriendCard({ bots: [
    { id: 'bot-1', name: `  <img src=x onerror=alert(1)>\u0000‮이름  `, lead: true, avatar: { image: 'file:///etc/passwd' } },
    { id: 'bot-2', name: long, lead: true, avatar: { character: 'orb-blue', extra: 1 } },
    { id: 'bot-3', name: '셋', avatar: { body: 1, face: 2, accessory: 3, palette: 4 } },
  ], scopes: ['work', 'files'] })).toEqual({ bots: [
    { id: 'bot-1', name: '<img src=x onerror=alert(1)> 이름', lead: true },
    { id: 'bot-2', name: '가'.repeat(BOT_NAME_CHARS), avatar: { character: 'orb-blue' } },
    { id: 'bot-3', name: '셋', avatar: { body: 1, face: 2, accessory: 3, palette: 4 } },
  ], scopes: ['work'] })
  for (const bad of [
    { bots: [{ id: '../../x', name: 'a' }], scopes: [] },
    { bots: [{ id: 'a', name: '   ' }], scopes: [] },
    { bots: [{ id: 'a', name: 'a' }, { id: 'a', name: 'b' }], scopes: [] },
    { bots: Array.from({ length: CARD_BOTS + 1 }, (_, n) => ({ id: `b${n}`, name: 'b' })), scopes: [] },
    { bots: [] },
    'x',
  ]) expect(readFriendCard(bad)).toBeUndefined()
})

it('a card carries a bot\'s small picture or preset tint both ways, and anything else on the wire falls back to the drawn default', () => {
  const photo = `data:image/jpeg;base64,${'Q'.repeat(7_000)}`
  const mine = [{ id: 'bot-p', name: '사진', avatar: { image: photo } }, { id: 'bot-t', name: '색', avatar: { tint: 5 } }, { id: 'bot-s', name: '벡터', avatar: { image: 'data:image/svg+xml;base64,PHN2Zz4=' } }]
  const sent = cardFor({ scopes: [] }, mine)
  expect(sent.bots.map(bot => bot.avatar)).toEqual([{ image: photo }, { tint: 5 }, { character: resolveCharacter('bot-s', undefined) }])
  expect(readFriendCard(JSON.parse(JSON.stringify(sent)))).toEqual(sent)
  const odd = readFriendCard({ bots: [
    { id: 'o1', name: 'a', avatar: { image: `data:image/png;base64,${'A'.repeat(9_000)}` } },
    { id: 'o2', name: 'b', avatar: { image: 'data:text/html;base64,PGI+' } },
    { id: 'o3', name: 'c', avatar: { image: 'data:image/jpeg;base64,/9j/"><svg onload=1>' } },
    { id: 'o4', name: 'd', avatar: { tint: 9 } },
  ], scopes: [] })
  expect(odd?.bots.map(bot => bot.avatar)).toEqual([undefined, undefined, undefined, undefined])
  const full = Array.from({ length: CARD_BOTS }, (_, n) => ({ id: `f${n}`, name: 'f', avatar: { image: photo } }))
  expect(JSON.stringify(cardFor({ scopes: ['work'] }, full)).length).toBeLessThan(CARD_BYTES)
  expect(readFriendCard({ bots: full.slice(0, 1).map(bot => ({ ...bot, name: 'f', pad: 'x'.repeat(CARD_BYTES) })), scopes: [] })).toBeUndefined()
})

it('the card sent to a friend holds only the bots shown to that friend, by name and avatar, and an old record reads as one bot', () => {
  const bots = [{ id: 'bot-a', name: '해나', primary: true as const, avatar: { image: 'x.png' }, purpose: '비밀 역할' }, { id: 'bot-b', name: '도담', avatar: { character: 'orb-blue' as const } }]
  expect(cardFor({ scopes: ['work'] }, bots)).toEqual({ bots: [{ id: 'bot-a', name: '해나', lead: true, avatar: { character: resolveCharacter('bot-a', undefined) } }, { id: 'bot-b', name: '도담', avatar: { character: 'orb-blue' } }], scopes: ['work'] })
  expect(cardFor({ scopes: [], shows: ['bot-b'] }, bots)).toEqual({ bots: [{ id: 'bot-b', name: '도담', avatar: { character: 'orb-blue' } }], scopes: [] })
  expect(friendBots({ bot: '대패' })).toEqual([{ id: '', name: '대패', lead: true }])
  expect(addressedBot({ shows: ['bot-b'] }, bots)).toBeUndefined()
  expect(addressedBot({}, bots)?.id).toBe('bot-a')
  expect(addressedBot({ shows: ['bot-b'] }, bots, 'bot-b')?.id).toBe('bot-b')
})
