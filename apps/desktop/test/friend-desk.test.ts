import { mkdtemp, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { allowedAddress, changeFriends, ConnectorError, createBot, DEFAULT_RANGES, FRIEND_KEY, FRIENDS_MAX, fingerprint, identity, INVITE_MINUTES, INVITE_REASONS, initVault, openSession, pairedHub, pairedTransport, readFriends, readOutbox, type Friend, type FriendDesk, type FriendSecrets, type PairedHub, type Transport } from 'core'
import { memorySecrets } from '../src/main/connectors.js'
import { friendDesk, INVITES_MAX } from '../src/main/friends.js'
import { LAN_TRAITS } from '../src/main/lan-relay.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const open: FriendDesk[] = []
afterEach(async () => { await Promise.all(open.splice(0).map(desk => desk.close())) })

async function side(hub: PairedHub, address: string, bot: string, person: string, secrets: FriendSecrets = memorySecrets(), shape: (real: Transport) => Transport = real => real) {
  const root = await realpath(await mkdtemp(resolve('tmp/friend-desk-')))
  const paths = await initVault(join(root, 'vault'), { git: false })
  await createBot(paths, { name: bot })
  const desk = friendDesk({ paths, secrets, person, loopback: true, transport: allowed => shape(pairedTransport(hub, address, allowed)), answer: { engine: async () => undefined, owner: async () => 'cancel' } })
  open.push(desk)
  return { paths, desk, secrets, address }
}
const friendsOf = async (paths: Awaited<ReturnType<typeof side>>['paths']) => (await readFriends(paths)).friends.map(one => ({ name: one.name, owner: one.owner, status: one.status }))

async function befriend(hub: PairedHub) {
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담'), nuri = await side(hub, '127.0.0.2', '대패', '누리')
  const { link, done } = await sodam.desk.invite() as { link: string; done: string }
  expect(done).toBe('Nobody is a friend yet.')
  const accepted = await nuri.desk.accept(link) as { reply: string; from: unknown; done: string }
  expect(accepted.from).toEqual({ name: '톱밥', owner: '소담' })
  expect(accepted.done).toBe('Not friends yet. This reply link goes back to 소담.')
  expect(await friendsOf(nuri.paths)).toEqual([{ name: '톱밥', owner: '소담', status: 'pending' }])
  expect(await sodam.desk.accept(accepted.reply)).toEqual({ friend: { name: '대패', owner: '누리' }, done: 'Friends now, on both sides.' })
  await new Promise(done => setTimeout(done, 20))
  return { sodam, nuri }
}

async function knock(hub: PairedHub, as: FriendSecrets, at: string, address: string) {
  const me = await identity(as, false)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const channel = await pairedTransport(hub, address, allowedAddress(DEFAULT_RANGES, { loopback: true })).again(at)
  if (channel === 'unreachable') return undefined
  const asked: string[] = []
  const opened = await openSession(channel, me, () => true, () => true, async (_from, text) => { asked.push(text); return { refused: 'not_shared' } })
  return opened?.session
}

it('an invite, its reply and the reply opened make both sides friends, and each side lists the other', async () => {
  const hub = pairedHub(), { sodam, nuri } = await befriend(hub)
  expect(await friendsOf(sodam.paths)).toEqual([{ name: '대패', owner: '누리', status: 'active' }])
  expect(await friendsOf(nuri.paths)).toEqual([{ name: '톱밥', owner: '소담', status: 'active' }])
  expect(await sodam.desk.list()).toEqual({ friends: [{ name: '대패', owner: '누리', connected: true }], waiting: [], blocked: [] })
})

it('every step of making a friend reports only where the friendship stands, never a later step for the person to take', async () => {
  const hub = pairedHub(), { sodam, nuri } = await befriend(hub)
  const friend = (await readFriends(sodam.paths)).friends[0]!
  const again = await sodam.desk.invite(friend) as { done: string }
  const fresh = await nuri.desk.invite() as { link: string; done: string }
  const third = await side(hub, '127.0.0.3', '끌', '하늬')
  const replied = await third.desk.accept(fresh.link) as { done: string }
  for (const done of [again.done, fresh.done, replied.done]) {
    expect(done.split(/(?<=\.) /).length).toBeLessThanOrEqual(2)
    expect(done).not.toMatch(/;|\bonce\b|\bafter\b|\bthen\b|\bopens?\b/)
  }
})

it('a question from an active friend with nothing shared still goes on to the answer step, which here has no model and gives no answer, and after a block or a removal the friend is closed at the hello', async () => {
  const hub = pairedHub(), { sodam, nuri } = await befriend(hub)
  await changeFriends(sodam.paths, friends => { for (const one of friends) one.scopes = [] })
  const asking = await knock(hub, nuri.secrets, sodam.address, '127.0.0.3')
  expect(await asking!.wait((await asking!.send({ id: 'q1', text: '의자 다리 몇 개 남았어?' })).id)).toMatchObject({ state: 'TASK_STATE_REJECTED', refused: 'no_answer' })
  const [friend] = (await readFriends(sodam.paths)).friends
  await sodam.desk.block(friend!)
  await asking!.closed
  expect(await knock(hub, nuri.secrets, sodam.address, '127.0.0.4')).toBeUndefined()
  expect(await friendsOf(sodam.paths)).toEqual([{ name: '대패', owner: '누리', status: 'blocked' }])
  await sodam.desk.remove(friend!)
  expect(await friendsOf(sodam.paths)).toEqual([])
  expect(await knock(hub, nuri.secrets, sodam.address, '127.0.0.5')).toBeUndefined()
})

it('a friend no longer active on this side gets nothing from the outbox, even over a connection that is still open', async () => {
  const hub = pairedHub(), { sodam } = await befriend(hub)
  const [friend] = (await readFriends(sodam.paths)).friends
  await changeFriends(sodam.paths, friends => { for (const one of friends) one.status = 'blocked' })
  expect(await sodam.desk.queue({ friend: friend!.id, text: '선반 몇 칸 남았어?', from: 'person', thread: 'room-a' })).toEqual({ reachable: true })
  await new Promise(done => setTimeout(done, 50))
  expect((await readOutbox(sodam.paths)).map(one => one.state)).toEqual(['queued'])
})

it('a fourth invite drops the first, so its reply is refused; an invite cannot be opened twice', async () => {
  const hub = pairedHub()
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담'), nuri = await side(hub, '127.0.0.2', '대패', '누리')
  const links: string[] = []
  for (let at = 0; at <= INVITES_MAX; at++) links.push((await sodam.desk.invite() as { link: string }).link)
  const accepted = await nuri.desk.accept(links[0]!) as { reply: string }
  expect(await nuri.desk.accept(links[0]!)).toEqual({ refused: 'This friend link was already used.', reason: 'used' })
  expect(await sodam.desk.accept(accepted.reply)).toEqual({ refused: 'This reply does not answer a friend link made on this computer since the app started.', reason: 'unknown_reply' })
  expect(await friendsOf(sodam.paths)).toEqual([])
  expect(await sodam.desk.accept(`이거 내 초대야\n${links[1]!}`)).toMatchObject({ reason: 'own' })
  const second = await nuri.desk.accept(links[1]!) as { reply: string }
  expect(await sodam.desk.accept(second.reply)).toHaveProperty('friend')
  expect(await sodam.desk.accept(second.reply)).toEqual({ refused: 'This reply was already used.', reason: 'used' })
})

it('two invites made at once on a fresh slow store both lead to a friendship, and one link opened twice at once is taken once', async () => {
  const hub = pairedHub(), kept = new Map<string, string>(), pause = () => new Promise(done => setTimeout(done, 5))
  const slow: FriendSecrets = { get: async key => { await pause(); return kept.get(key) }, set: async (key, value) => { await pause(); kept.set(key, value) }, delete: async key => { kept.delete(key) } }
  const harbor = await side(hub, '127.0.0.1', '돛대', '해랑', slow)
  const pier = await side(hub, '127.0.0.2', '닻줄', '바다'), dock = await side(hub, '127.0.0.3', '부표', '물결')
  const [first, second] = await Promise.all([harbor.desk.invite(), harbor.desk.invite()]) as { link: string }[]
  const both = await Promise.all([pier.desk.accept(first!.link), pier.desk.accept(first!.link)])
  expect(both.filter(one => 'refused' in one)).toEqual([{ refused: 'This friend link was already used.', reason: 'used' }])
  const reply = (both.find(one => 'reply' in one) as { reply: string }).reply
  const { reply: other } = await dock.desk.accept(second!.link) as { reply: string }
  expect(await harbor.desk.accept(reply)).toEqual({ friend: { name: '닻줄', owner: '바다' }, done: 'Friends now, on both sides.' })
  expect(await harbor.desk.accept(other)).toEqual({ friend: { name: '부표', owner: '물결' }, done: 'Friends now, on both sides.' })
})

it('when the end that answered holds another key than its reply names, no one becomes a friend', async () => {
  const hub = pairedHub()
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담'), nuri = await side(hub, '127.0.0.2', '대패', '누리')
  const { link } = await sodam.desk.invite() as { link: string }
  const { reply } = await nuri.desk.accept(link) as { reply: string }
  const other = memorySecrets()
  await identity(other, true)
  await nuri.secrets.set(FRIEND_KEY, (await other.get(FRIEND_KEY))!)
  expect(await sodam.desk.accept(reply)).toEqual({ refused: expect.stringContaining('could not prove'), reason: 'unreachable' })
  await new Promise(done => setTimeout(done, 20))
  expect(await friendsOf(sodam.paths)).toEqual([])
  expect(await friendsOf(nuri.paths)).toEqual([])
})

it('an offer whose only address is outside the range yields no channel', async () => {
  const hub = pairedHub()
  const sodam = await side(hub, '192.168.0.9', '톱밥', '소담'), nuri = await side(hub, '127.0.0.2', '대패', '누리')
  const { link } = await sodam.desk.invite() as { link: string }
  expect(await nuri.desk.accept(link)).toEqual({ refused: expect.stringContaining('could not be reached'), reason: 'unreachable' })
  expect(await friendsOf(nuri.paths)).toEqual([])
})

it('with no secure storage the invite returns the fact and nothing is written', async () => {
  const hub = pairedHub(), sealing: FriendSecrets = { get: async () => undefined, set: async () => { throw new ConnectorError('no_secure_storage') }, delete: async () => undefined }
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담', sealing)
  expect(await sodam.desk.invite()).toEqual({ refused: expect.stringContaining('no secure place'), reason: 'no_key' })
  expect((await readdir(sodam.paths.cache)).filter(name => name.startsWith('friend'))).toEqual([])
})

it('a friend that stays on keeps its saved last time fresh every ping period, so a later start shows how long ago it was really there', async () => {
  const hub = pairedHub(), { sodam } = await befriend(hub)
  const saved = async () => Date.parse((await readFriends(sodam.paths)).friends[0]?.seen ?? '')
  await vi.waitFor(async () => expect(await saved()).toBeGreaterThan(0))
  const first = await saved()
  await vi.advanceTimersByTimeAsync(LAN_TRAITS.pingMs * 3)
  await vi.waitFor(async () => expect(await saved() - first).toBeGreaterThanOrEqual(LAN_TRAITS.pingMs * 3))
  expect(await sodam.desk.list()).toMatchObject({ friends: [{ connected: true }] })
})

it('a desk that starts again reaches its active friends through the saved link, and the other end checks it at the hello', async () => {
  const hub = pairedHub(), { sodam } = await befriend(hub)
  await sodam.desk.close()
  const again = friendDesk({ paths: sodam.paths, secrets: sodam.secrets, loopback: true, transport: allowed => pairedTransport(hub, sodam.address, allowed), answer: { engine: async () => undefined, owner: async () => 'cancel' } })
  open.push(again)
  await again.ready
  await vi.waitFor(async () => expect(await again.list()).toMatchObject({ friends: [{ name: '대패', connected: true }] }))
})

const failsOnce = <T extends unknown[], R>(real: (...args: T) => Promise<R>) => {
  let left = 1
  return (...args: T): Promise<R> => left-- > 0 ? Promise.reject(new Error('window gone')) : real(...args)
}

it('a link whose answer broke in the connection window can be opened again once it recovers', async () => {
  const hub = pairedHub()
  const lamp = await side(hub, '127.0.0.1', '등불', '하람'), wick = await side(hub, '127.0.0.2', '심지', '도담', memorySecrets(), real => ({ ...real, accept: failsOnce(real.accept) }))
  const { link } = await lamp.desk.invite() as { link: string }
  await expect(wick.desk.accept(link)).rejects.toThrow('window gone')
  expect(await friendsOf(wick.paths)).toEqual([])
  const { reply } = await wick.desk.accept(link) as { reply: string }
  expect(await lamp.desk.accept(reply)).toEqual({ friend: { name: '심지', owner: '도담' }, done: 'Friends now, on both sides.' })
})

it('a link refused for a full friend list is not spent, so it opens after a friend is let go', async () => {
  const hub = pairedHub()
  const kite = await side(hub, '127.0.0.1', '연살', '바람'), reel = await side(hub, '127.0.0.2', '얼레', '구름')
  await changeFriends(reel.paths, (_friends, all) => {
    for (let at = 0; at < FRIENDS_MAX; at++) all.push({ id: fingerprint(`key-${at}`), key: `key-${at}`, name: `실패${at}`, bot: `실패${at}`, owner: '들판', status: 'active', scopes: ['work'], addedAt: new Date(0).toISOString() } satisfies Friend)
  })
  const { link } = await kite.desk.invite() as { link: string }
  expect(await reel.desk.accept(link)).toEqual({ refused: `At most ${FRIENDS_MAX} friends.`, reason: 'full' })
  await reel.desk.remove((await readFriends(reel.paths)).friends[0]!)
  const { reply } = await reel.desk.accept(link) as { reply: string }
  expect(await kite.desk.accept(reply)).toEqual({ friend: { name: '얼레', owner: '구름' }, done: 'Friends now, on both sides.' })
})

it('a reply whose opening broke in the connection window lets go of the invite it used', async () => {
  const hub = pairedHub(), drops: string[] = []
  const mast = await side(hub, '127.0.0.1', '돛', '이랑', memorySecrets(), real => ({ ...real, invite: async () => { const made = await real.invite(); return { ...made, open: failsOnce(made.open), drop: () => { drops.push('drop'); made.drop() } } } }))
  const sail = await side(hub, '127.0.0.2', '키', '너울')
  const { link } = await mast.desk.invite() as { link: string }
  const { reply } = await sail.desk.accept(link) as { reply: string }
  await expect(mast.desk.accept(reply)).rejects.toThrow('window gone')
  expect(drops).toEqual(['drop'])
  expect(await friendsOf(mast.paths)).toEqual([])
})

it('an invite still works after a slow messenger round trip within its window, and after the window it is refused with the time as the reason', async () => {
  const hub = pairedHub()
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담'), nuri = await side(hub, '127.0.0.2', '대패', '누리'), bora = await side(hub, '127.0.0.3', '끌', '보라')
  const slow = await sodam.desk.invite() as { link: string; expires: string }
  expect(Date.parse(slow.expires) - Date.now()).toBe(INVITE_MINUTES * 60_000)
  await vi.advanceTimersByTimeAsync((INVITE_MINUTES - 2) * 60_000)
  const { reply } = await nuri.desk.accept(`메신저로 받은 거 붙여요\n${slow.link}`) as { reply: string }
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await sodam.desk.accept(reply)).toHaveProperty('friend')
  const late = await sodam.desk.invite() as { link: string }
  await vi.advanceTimersByTimeAsync((INVITE_MINUTES + 1) * 60_000)
  expect(await bora.desk.accept(late.link)).toMatchObject({ reason: 'expired' })
})

it('every way a link fails to open comes back as words plus one reason from the closed list, so the sheet can say which case it is', async () => {
  const hub = pairedHub(), sealing: FriendSecrets = { get: async () => undefined, set: async () => { throw new ConnectorError('no_secure_storage') }, delete: async () => undefined }
  const pine = await side(hub, '127.0.0.1', '솔방울', '가람'), cedar = await side(hub, '127.0.0.2', '향나무', '바다')
  const far = await side(hub, '10.20.0.4', '먼산', '하늘'), locked = await side(hub, '127.0.0.3', '자물쇠', '보람', sealing)
  const { link } = await pine.desk.invite() as { link: string }
  const { reply } = await cedar.desk.accept(link) as { reply: string }
  const swapped = memorySecrets()
  await identity(swapped, true)
  await cedar.secrets.set(FRIEND_KEY, (await swapped.get(FRIEND_KEY))!)
  const { link: distant } = await far.desk.invite() as { link: string }
  const results = [await pine.desk.accept(reply), await pine.desk.accept(reply), await pine.desk.accept(link), await cedar.desk.accept(link), await pine.desk.accept(`${link}x`), await locked.desk.invite(), await locked.desk.accept(link), await cedar.desk.accept(distant)]
  for (const result of results) {
    expect(Object.keys(result)).toEqual(['refused', 'reason'])
    expect(String(result['refused'])).toMatch(/^[A-Z][^_]* [^_]*\.$/)
    expect(INVITE_REASONS).toContain(result['reason'])
  }
})
