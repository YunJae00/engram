import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createBot, identity, initVault, loadBots, makeCode, newToken, readInvite, openSession, pairedHub, pairedTransport, PERSON_MEMORY, readBotTranscript, readFriends, recordFacts, TEAM_MEMORY, allowedAddress, DEFAULT_RANGES, type Engine, type FriendSecrets, type PairedHub, type ToolSessionJob } from 'core'
import { updateBot } from 'core/src/bots'
import { memorySecrets } from '../src/main/connectors.js'
import { friendDesk, roomOf, type Desk } from '../src/main/friends.js'
import { stateTurn } from '../src/shared/rooms.js'
import { idle } from './helpers/fake-clock.js'

const open: Desk[] = []
afterEach(async () => { await Promise.all(open.splice(0).map(desk => desk.close())) })

const engineOf = (jobs: ToolSessionJob[]): Engine => ({ id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: `${job.system.match(/You are ([^,.]+)[,.]/)?.[1]}예요.` } } }) as unknown as Engine

async function side(hub: PairedHub, address: string, bots: { name: string; purpose?: string }[], person: string, secrets: FriendSecrets = memorySecrets(), avatar?: (address: string) => { image: string } | undefined) {
  const root = await realpath(await mkdtemp(resolve('tmp/friend-bots-')))
  const paths = await initVault(join(root, 'vault'), { git: false })
  for (const bot of bots) await createBot(paths, bot)
  const jobs: ToolSessionJob[] = [], left: string[] = [], changes: string[][] = [], added: string[] = []
  const desk = friendDesk({ paths, secrets, person, loopback: true, ...avatar ? { avatar } : {}, transport: allowed => pairedTransport(hub, address, allowed), answer: {
    engine: async () => ({ engine: engineOf(jobs), guided: false }),
    owner: async () => 'cancel',
    left: room => left.push(room),
  }, changed: name => { if (name) added.push(name); void readFriends(paths).then(book => changes.push(book.friends.map(one => one.status))) } })
  open.push(desk)
  return { paths, desk, secrets, jobs, left, changes, added }
}

async function friends(hub = pairedHub()) {
  const sodam = await side(hub, '127.0.0.1', [{ name: '톱밥' }], '소담')
  const nuri = await side(hub, '127.0.0.2', [{ name: '대패' }, { name: '끌', purpose: '마감 담당' }], '누리')
  await recordFacts(nuri.paths, TEAM_MEMORY, [{ text: '의자 다리 네 개 깎기 끝', kind: 'done' }])
  await recordFacts(nuri.paths, PERSON_MEMORY, ['공방 열쇠는 화분 밑'])
  const { link } = await sodam.desk.invite() as { link: string }
  const { reply } = await nuri.desk.accept(link) as { reply: string }
  await sodam.desk.accept(reply)
  return { hub, sodam, nuri }
}

it('a friend\'s bot picture is shown only as this side re-made it from its pixels, a preset tint passes as it is, and with no re-maker the picture falls back', async () => {
  const hub = pairedHub(), sent = 'data:image/jpeg;base64,U0VOVA==', made = 'data:image/jpeg;base64,TUFERQ=='
  const seen: string[] = []
  const sodam = await side(hub, '127.0.0.1', [{ name: '톱밥' }], '소담', memorySecrets(), address => { seen.push(address); return { image: made } })
  const nuri = await side(hub, '127.0.0.2', [{ name: '대패' }, { name: '끌' }], '누리')
  const [plane, chisel] = await loadBots(nuri.paths)
  await updateBot(nuri.paths, plane!.id, { avatar: { image: sent } })
  await updateBot(nuri.paths, chisel!.id, { avatar: { tint: 6 } })
  const { link } = await sodam.desk.invite() as { link: string }
  const { reply } = await nuri.desk.accept(link) as { reply: string }
  await sodam.desk.accept(reply)
  await vi.waitFor(async () => expect((await sodam.desk.rooms()).map(one => [one.name, one.avatar])).toEqual([['대패', { image: made }], ['끌', { tint: 6 }]]))
  expect(seen).toContain(sent)
  await vi.waitFor(async () => expect((await nuri.desk.rooms()).map(one => one.name)).toEqual(['톱밥']))
  await updateBot(sodam.paths, (await loadBots(sodam.paths))[0]!.id, { avatar: { image: sent } })
  await sodam.desk.sync()
  await vi.waitFor(async () => expect((await nuri.desk.rooms())[0]!.avatar).toBeUndefined())
})

const rowsOf = async (desk: Desk) => (await desk.rooms()).map(({ name, owner }) => [name, owner])
const lastState = async (paths: Parameters<typeof readBotTranscript>[0], room: string) => vi.waitFor(async () => {
  const last = (await readBotTranscript(paths, room)).at(-1)!
  const state = stateTurn(last)
  expect(last.role === 'assistant' && state !== 'waiting' && state !== 'queued').toBe(true)
  return state ?? `${last.by?.name}: ${last.text}`
})

it('a friend sees every bot the owner shows, and each one answers as itself with only ask_owner and only the shared work status', async () => {
  const { sodam, nuri } = await friends()
  await vi.waitFor(async () => expect(await rowsOf(sodam.desk)).toEqual([['대패', '누리'], ['끌', '누리']]))
  const rooms = await sodam.desk.rooms()
  expect(new Set(rooms.map(one => one.room)).size).toBe(2)
  expect(rooms[0]!.room).toBe(roomOf((await readFriends(sodam.paths)).friends[0]!))
  for (const [n, row] of rooms.entries()) {
    await sodam.desk.send(row.room, '요즘 끝낸 일 있어요?')
    expect(await lastState(sodam.paths, row.room)).toBe(`${row.name}: ${row.name}예요.`)
    const job = nuri.jobs[n]!
    expect(job.tools.map(one => one.name)).toEqual(['ask_owner'])
    expect(job.system).toContain(`You are ${row.name}${row.name === '끌' ? ', 마감 담당' : ''}. Talk with your owner's friend`)
    expect(job.prompt).toContain('의자 다리 네 개 깎기 끝')
    expect(`${job.system}${job.opening ?? ''}${job.prompt}`).not.toContain('화분')
  }
  expect(sodam.jobs).toEqual([])
})

it('hiding a bot by its owner removes its row on the other side at the next sync, and a message addressed to it is refused before any model runs', async () => {
  const { hub, sodam, nuri } = await friends()
  await vi.waitFor(async () => expect(await rowsOf(sodam.desk)).toHaveLength(2))
  const hidden = (await sodam.desk.rooms())[1]!
  const kkeul = (await loadBots(nuri.paths)).find(bot => bot.name === '끌')!
  const daepae = (await loadBots(nuri.paths)).find(bot => bot.primary)!
  await nuri.desk.share((await readFriends(nuri.paths)).friends[0]!, { shows: [daepae.id] })
  await vi.waitFor(async () => expect(await rowsOf(sodam.desk)).toEqual([['대패', '누리']]))
  await vi.waitFor(() => expect(sodam.left).toEqual([hidden.room]))
  await sodam.desk.send(hidden.room, '끌, 마감 언제야?')
  expect(await lastState(sodam.paths, hidden.room)).toBe('hidden')

  const me = await identity(sodam.secrets, false)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const channel = await pairedTransport(hub, '127.0.0.1', allowedAddress(DEFAULT_RANGES, { loopback: true })).again('127.0.0.2')
  if (channel === 'unreachable') throw new Error('unreachable')
  const opened = await openSession(channel, me, () => true, () => true, async () => ({ refused: 'not_shared' }))
  const task = await opened!.session.send({ id: 'stale-1', text: '끌, 마감 언제야?', bot: kkeul.id })
  expect(await opened!.session.wait(task.id)).toMatchObject({ refused: 'hidden' })
  const other = await opened!.session.send({ id: 'stale-2', text: '없는 봇에게', bot: 'bot-none' })
  expect(await opened!.session.wait(other.id)).toMatchObject({ refused: 'hidden' })
  expect(nuri.jobs).toEqual([])
})

it('every change to a friend reaches the list through the one changed event, the invite recipient\'s pending friend turning active included', async () => {
  const { sodam, nuri } = await friends()
  await vi.waitFor(() => expect(nuri.changes.some(statuses => statuses.includes('active'))).toBe(true))
  await vi.waitFor(() => expect(sodam.changes.some(statuses => statuses.includes('active'))).toBe(true))
  expect([nuri.added, sodam.added]).toEqual([['소담'], ['누리']])
  const before = sodam.changes.length
  await createBot(nuri.paths, { name: '사포' })
  await nuri.desk.sync()
  await vi.waitFor(async () => expect(await rowsOf(sodam.desk)).toHaveLength(3))
  await idle()
  expect(sodam.changes.length).toBeGreaterThan(before)
  const settled = sodam.changes.length
  await nuri.desk.sync()
  await idle()
  expect(sodam.changes.length).toBe(settled)
  await sodam.desk.remove((await readFriends(sodam.paths)).friends[0]!)
  await vi.waitFor(() => expect(sodam.changes.at(-1)).toEqual([]))
  expect(sodam.left).toHaveLength(3)
})

it('a card that arrives while the invite recipient is still waiting to become a friend is kept and shown once the friendship is made', async () => {
  const hub = pairedHub()
  const haram = await side(hub, '127.0.0.2', [{ name: '물레' }], '하람')
  const me = await identity(memorySecrets(), true)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const invitation = await pairedTransport(hub, '127.0.0.1', allowedAddress(DEFAULT_RANGES, { loopback: true })).invite()
  const link = makeCode(me, { kind: 'invite', person: '바람', bot: '가마', token: newToken(), expires: new Date(Date.now() + 600_000).toISOString(), wire: invitation.offer })
  const { reply } = await haram.desk.accept(link) as { reply: string }
  const opened = readInvite(reply, new Date())
  if ('refused' in opened) throw new Error(opened.refused)
  const channel = await invitation.open(opened.wire)
  if (channel === 'unreachable') throw new Error('unreachable')
  const session = await openSession(channel, me, id => id === opened.id, () => true, async () => ({ refused: 'not_shared' }))
  session!.session.card({ bots: [{ id: 'kiln', name: '가마', lead: true }, { id: 'glaze', name: '유약' }], scopes: ['work'] })
  await vi.waitFor(async () => expect(await rowsOf(haram.desk)).toEqual([['가마', '바람'], ['유약', '바람']]))
  expect((await readFriends(haram.paths)).friends.map(one => one.status)).toEqual(['active'])
  expect(haram.added).toEqual(['바람'])
})

it('an old friend record without a bot list reads as a friend with one bot in its old room, and reading it never rewrites the file', async () => {
  const sodam = await side(pairedHub(), '127.0.0.1', [{ name: '톱밥' }], '소담')
  const other = await identity(memorySecrets(), true)
  if (!other || other === 'no_secure_storage') throw new Error('no key')
  const file = join(sodam.paths.cache, 'friends.json')
  const old = JSON.stringify({ friends: [{ id: other.id, key: other.key, name: '대패', bot: '대패', owner: '누리', status: 'active', scopes: ['work'], addedAt: '2026-11-01T00:00:00.000Z' }] })
  await writeFile(file, old)
  await sodam.desk.ready
  expect(await sodam.desk.rooms()).toEqual([{ room: `friend-${other.id.slice(0, 16)}`, friend: other.id, name: '대패', owner: '누리', connected: false, tells: true }])
  expect(await readFile(file, 'utf8')).toBe(old)
})
