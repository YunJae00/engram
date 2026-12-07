import { mkdtemp, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createBot, initVault, isOpen, pairedHub, pairedTransport, readExchanges, readFriends, readOutbox, type Engine, type FriendSecrets, type OutboxEntry, type PairedHub, type ToolSessionJob, type VaultPaths } from 'core'
import { memorySecrets } from '../src/main/connectors.js'
import { friendDesk, RETRY_AT, RETRY_EVERY, type Desk, type OwnerSaid } from '../src/main/friends.js'

const open: Desk[] = []
afterEach(async () => { vi.useRealTimers(); await Promise.all(open.splice(0).map(desk => desk.close())) })

type Script = (job: ToolSessionJob) => Promise<string>
const engineOf = (script: Script, jobs: ToolSessionJob[]): Engine => ({ id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: await script(job) } } }) as unknown as Engine

interface Side { paths: VaultPaths; desk: Desk; secrets: FriendSecrets; address: string; jobs: ToolSessionJob[]; landed: OutboxEntry[]; tries: number[] }
async function side(hub: PairedHub, address: string, bot: string, person: string, script: Script, owner: () => Promise<OwnerSaid> = async () => 'cancel', from?: Pick<Side, 'paths' | 'secrets'>): Promise<Side> {
  const paths = from?.paths ?? await initVault(join(await realpath(await mkdtemp(resolve('tmp/friend-ask-'))), 'vault'), { git: false })
  if (!from) await createBot(paths, { name: bot })
  const secrets = from?.secrets ?? memorySecrets(), jobs: ToolSessionJob[] = [], landed: OutboxEntry[] = [], tries: number[] = []
  const desk = friendDesk({ paths, secrets, person, loopback: true, landed: entry => landed.push(entry), transport: allowed => {
    const wire = pairedTransport(hub, address, allowed)
    return { ...wire, again: saved => { tries.push(Date.now()); return wire.again(saved) } }
  }, answer: { engine: async () => ({ engine: engineOf(script, jobs), guided: false }), owner: async () => owner() } })
  open.push(desk)
  await desk.ready
  return { paths, desk, secrets, address, jobs, landed, tries }
}

async function shop(farScript: Script, owner?: () => Promise<OwnerSaid>) {
  const hub = pairedHub()
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담', async () => '네.')
  const nuri = await side(hub, '127.0.0.2', '대패', '누리', farScript, owner)
  const { link } = await sodam.desk.invite() as { link: string }
  const { reply } = await nuri.desk.accept(link) as { reply: string }
  await sodam.desk.accept(reply)
  const [friend] = (await readFriends(sodam.paths)).friends
  return { hub, sodam, nuri, friend: friend! }
}
const ask = (from: Side, friend: string, text: string) => from.desk.queue({ friend, text, from: 'bot', thread: 'bot-sodam', job: 't1', part: `m-${text.length}` })
const questions = (job: ToolSessionJob) => job.prompt
const flushed = async (done: () => boolean) => { for (let n = 0; n < 5_000 && !done(); n++) await new Promise(next => setImmediate(next)) }

it('a question to a friend that is off waits in the outbox, goes once and in order when they are back, and each answer lands once with its job and part', async () => {
  const { hub, sodam, nuri, friend } = await shop(async job => `받았어요: ${questions(job).includes('식탁') ? '식탁' : '의자'}`)
  hub.off(nuri.address)
  await new Promise(done => setTimeout(done, 20))
  expect(await ask(sodam, friend.id, '의자 다리 몇 개 남았어요?')).toEqual({ reachable: false })
  expect(await ask(sodam, friend.id, '식탁 상판은 다 말랐어요?')).toEqual({ reachable: false })
  expect((await readOutbox(sodam.paths)).map(one => one.state)).toEqual(['queued', 'queued'])
  hub.on(nuri.address)
  await nuri.desk.close()
  const back = await side(hub, nuri.address, '대패', '누리', async job => `받았어요: ${questions(job).includes('식탁') ? '식탁' : '의자'}`, undefined, nuri)
  await vi.waitFor(() => expect(sodam.landed).toHaveLength(2), { timeout: 10_000 })
  expect(sodam.landed.map(one => [one.text, one.state, one.answer, one.job])).toEqual([['의자 다리 몇 개 남았어요?', 'answered', '받았어요: 의자', 't1'], ['식탁 상판은 다 말랐어요?', 'answered', '받았어요: 식탁', 't1']])
  expect(back.jobs).toHaveLength(2)
  expect(hub.received(back.address).filter(frame => frame.includes('"SendMessage"'))).toHaveLength(2)
  expect((await readExchanges(sodam.paths)).map(one => [one.direction, one.state])).toEqual([['asked', 'answered'], ['asked', 'answered']])
})

it('a question sent before the asking side restarts is settled after the restart by asking for its state: the far side answers it once and the answer lands once', async () => {
  let approve!: (said: OwnerSaid) => void
  const decided = new Promise<OwnerSaid>(done => { approve = done })
  const { hub, sodam, nuri, friend } = await shop(async job => {
    const run = job.tools.find(tool => tool.name === 'ask_owner')!
    await run.run({ question: '선반 견적' }, { task: '' })
    return '선반 견적은 120만 원이에요.'
  }, () => decided)
  await ask(sodam, friend.id, '선반 견적 얼마예요?')
  await vi.waitFor(async () => expect((await readOutbox(sodam.paths))[0]?.state).toBe('sent'))
  await sodam.desk.close()
  approve('approve')
  await vi.waitFor(() => expect(nuri.jobs).toHaveLength(1))
  const again = await side(hub, sodam.address, '톱밥', '소담', async () => '네.', undefined, sodam)
  await vi.waitFor(() => expect(again.landed).toHaveLength(1), { timeout: 10_000 })
  expect(again.landed[0]).toMatchObject({ state: 'answered', answer: '선반 견적은 120만 원이에요.' })
  expect(nuri.jobs).toHaveLength(1)
  expect(hub.received(nuri.address).filter(frame => frame.includes('"SendMessage"'))).toHaveLength(1)
  expect((await readOutbox(again.paths)).some(isOpen)).toBe(false)
})

it('the desk tries every active friend that is not reached at start, then 30 s and 2 min after it, then every 10 min, and a friend reached that way gets what waited', async () => {
  const { hub, sodam, nuri, friend } = await shop(async () => '네, 끝났어요.')
  await sodam.desk.close()
  hub.off(nuri.address)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const start = Date.now()
  const again = await side(hub, sodam.address, '톱밥', '소담', async () => '네.', undefined, sodam)
  await ask(again, friend.id, '의자 다 됐어요?')
  for (const [n, at] of [RETRY_AT[0]!, RETRY_AT[1]!, RETRY_AT[1]! + RETRY_EVERY, RETRY_AT[1]! + 2 * RETRY_EVERY].entries()) {
    await vi.advanceTimersByTimeAsync(start + at - Date.now())
    await flushed(() => again.tries.length > n + 1)
  }
  expect(again.tries.map(time => time - start)).toEqual([0, RETRY_AT[0], RETRY_AT[1], RETRY_AT[1]! + RETRY_EVERY, RETRY_AT[1]! + 2 * RETRY_EVERY])
  hub.on(nuri.address)
  await vi.advanceTimersByTimeAsync(RETRY_EVERY)
  vi.useRealTimers()
  await vi.waitFor(() => expect(again.landed.map(one => one.answer)).toEqual(['네, 끝났어요.']), { timeout: 10_000 })
})

it('an entry not answered a day after it was queued is marked undelivered and lands once with that fact; resend queues it again', async () => {
  const { hub, sodam, nuri, friend } = await shop(async () => '네.')
  hub.off(nuri.address)
  await new Promise(done => setTimeout(done, 20))
  await sodam.desk.close()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const again = await side(hub, sodam.address, '톱밥', '소담', async () => '네.', undefined, sodam)
  await ask(again, friend.id, '대패 날 갈았어요?')
  await vi.advanceTimersByTimeAsync(24 * 3_600_000 + RETRY_EVERY)
  await flushed(() => again.landed.length > 0)
  vi.useRealTimers()
  expect(again.landed.map(one => one.state)).toEqual(['undelivered'])
  expect(await again.desk.resend(friend)).toBe(1)
  expect((await readOutbox(again.paths)).filter(isOpen).map(one => one.text)).toEqual(['대패 날 갈았어요?'])
})

it('removing a friend drops its open entries and forgets its standing approval; blocking forgets the approval', async () => {
  const hub = pairedHub(), forgot: string[] = []
  const root = await realpath(await mkdtemp(resolve('tmp/friend-ask-')))
  const make = async (address: string, bot: string, person: string) => {
    const paths = await initVault(join(root, bot), { git: false })
    await createBot(paths, { name: bot })
    const desk = friendDesk({ paths, secrets: memorySecrets(), person, loopback: true, transport: allowed => pairedTransport(hub, address, allowed), standing: { covers: async () => true, keep: async () => undefined, forget: async id => { forgot.push(id) } }, answer: { engine: async () => undefined, owner: async () => 'cancel' } })
    open.push(desk)
    return { paths, desk }
  }
  const sodam = await make('127.0.0.1', '톱밥', '소담'), nuri = await make('127.0.0.2', '대패', '누리')
  const { link } = await sodam.desk.invite() as { link: string }
  await sodam.desk.accept((await nuri.desk.accept(link) as { reply: string }).reply)
  const [friend] = (await readFriends(sodam.paths)).friends
  hub.off('127.0.0.2')
  await new Promise(done => setTimeout(done, 20))
  await sodam.desk.queue({ friend: friend!.id, text: '의자?', from: 'person', thread: 'friend-x' })
  await sodam.desk.block(friend!)
  expect(forgot).toEqual([friend!.id])
  await sodam.desk.remove(friend!)
  expect(forgot).toEqual([friend!.id, friend!.id])
  expect(await readOutbox(sodam.paths)).toEqual([])
})

it('a new link made for a named friend reconnects the two with no new friend made, and a reply from any other bot is refused', async () => {
  const { hub, sodam, nuri, friend } = await shop(async () => '네.')
  const { link } = await sodam.desk.invite(friend) as { link: string }
  const { reply } = await nuri.desk.accept(link) as { reply: string }
  expect(await sodam.desk.accept(reply)).toMatchObject({ friend: { name: '대패', owner: '누리' } })
  expect((await readFriends(sodam.paths)).friends.map(one => [one.name, one.status])).toEqual([['대패', 'active']])
  expect((await readFriends(nuri.paths)).friends.map(one => [one.name, one.status])).toEqual([['톱밥', 'active']])
  const other = await side(hub, '127.0.0.5', '끌', '보람', async () => '네.')
  const second = await sodam.desk.invite(friend) as { link: string }
  const { reply: stranger } = await other.desk.accept(second.link) as { reply: string }
  expect(await sodam.desk.accept(stranger)).toEqual({ refused: expect.stringContaining('another bot') })
  expect((await readFriends(sodam.paths)).friends).toHaveLength(1)
})
