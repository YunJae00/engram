import { expect, it, vi } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { claimNext, createTask, enqueue, HOLD_DEFER_MS, INBOX_PRIORITY, listTasks, openItems, park, owedItemId, replyItemId, sendPeer, updateTask, type InboxKind, type TaskTeam, type TeamMember, type VaultPaths } from 'core'
import { done, setup } from './task-runner-fixture.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { botChannel, place, placeOf } from '../src/shared/place.js'

fakeClockEach()

type World = Awaited<ReturnType<typeof setup>>
interface Desk { world: World; starts: string[]; hold(): () => void; restart(): Promise<Desk> }
const BOT = 'bot-1', CHANNEL = botChannel(BOT)
const KINDS = Object.keys(INBOX_PRIORITY) as InboxKind[]
const said = (message: string) => ({ engineId: '', botId: BOT, channel: CHANNEL, message, history: [] })
let serial = 0
const SENDER = 'bot-9'
const seated = async (paths: VaultPaths): Promise<void> => { await mkdir(paths.cache, { recursive: true }); await writeFile(join(paths.cache, 'bots.json'), JSON.stringify({ bots: [BOT, SENDER].map(id => ({ id, name: id === BOT ? '다온' : '하람', purpose: '', createdAt: new Date().toISOString() })) })) }
const asked = async (paths: VaultPaths, label: string, job = `job-${label}-${++serial}`): Promise<string> => {
  await seated(paths)
  const sent = await sendPeer(paths, { task: { id: job, botId: SENDER }, part: { id: 'm1', brief: `${label} 다른 봇이 맡긴 일` }, from: { id: SENDER, name: '하람' }, to: { id: BOT, name: '다온' } })
  if (!sent.ok) throw new Error(sent.reason)
  return sent.item.id
}
const replied = async (paths: VaultPaths, label: string): Promise<string> => {
  const job = `sent-${label}-${++serial}`
  const added = await enqueue(paths, { id: replyItemId(job, 'm1'), botId: BOT, kind: 'bot_reply', text: '', replyTo: { botId: BOT, job, part: 'm1' }, reply: { state: 'done' } })
  if (!added.ok) throw new Error(added.reason)
  return added.item.id
}

export const ORDER_TRIGGERS: Record<InboxKind, (desk: Desk, label: string) => Promise<string>> = {
  user: async (desk, label) => (await desk.world.runner.accept(said(`${label} 사람이 보낸 말`), 'user')).id!,
  bot_reply: async (desk, label) => { if (label === 'ㄴ') return replied(desk.world.paths, label); const task = `ghost-${label}-${++serial}`; void desk.world.runner.report(task, CHANNEL); await vi.waitFor(async () => expect((await openItems(desk.world.paths, BOT)).map(item => item.id)).toContain(owedItemId(task))); return owedItemId(task) },
  bot: (desk, label) => asked(desk.world.paths, label),
  scheduled: async (desk, label) => (await desk.world.runner.accept({ ...said(`${label} 예약해 둔 일`), scheduled: true }, 'scheduled')).id!,
}

async function desk(at?: World['paths']): Promise<Desk> {
  const starts: string[] = [], gates: Promise<void>[] = []
  const world: World = await setup(async () => { await gates.shift(); return done('했어요') }, undefined, at, event => { if (event.type === 'bot:working' && event.working && placeOf(event.channel)?.botId === BOT) starts.push(world.runner.running(event.channel)?.id ?? '') })
  const made: Desk = { world, starts, hold: () => { let open = (): void => undefined; gates.push(new Promise(resolve => { open = resolve })); return open }, restart: () => desk(world.paths) }
  return made
}
const holding = async (made: Desk): Promise<() => void> => {
  const open = made.hold(), before = made.world.sent.length
  void made.world.runner.accept(said('먼저 하던 일'), 'user')
  await vi.waitFor(() => expect(made.world.sent).toHaveLength(before + 1))
  return open
}
const raw = async (made: Desk, kind: InboxKind, label: string): Promise<string> => {
  if (kind === 'bot') return asked(made.world.paths, label)
  if (kind === 'bot_reply' && label === 'ㄴ') return replied(made.world.paths, label)
  const added = await enqueue(made.world.paths, { botId: BOT, kind, text: `${label} 바로 넣은 ${kind}`, ...(kind === 'bot_reply' ? { id: owedItemId(`ghost-${label}-${++serial}`) } : {}), ...(kind === 'scheduled' ? { request: { scheduled: true } } : {}) })
  if (!added.ok) throw new Error(added.reason)
  return added.item.id
}
const parked = async (made: Desk): Promise<{ task: string; card: string }> => {
  const task = await createTask(made.world.paths, '확인이 필요한 일', BOT)
  const item = await raw(made, 'user', '확인')
  await claimNext(made.world.paths, BOT)
  await park(made.world.paths, BOT, item, task.id)
  await updateTask(made.world.paths, task.id, t => { t.state = 'waiting'; t.turns = 1; t.inbox = item; t.approvals.push({ id: 'card-1', words: '보내기', host: 'mail.example', url: 'https://mail.example/send', at: new Date().toISOString() }) })
  return { task: task.id, card: 'card-1' }
}

interface Trigger { name: string; fire(made: Desk, queue: (direct?: boolean) => Promise<void>): Promise<Desk>; drops?: InboxKind[] }
const TRIGGERS: Trigger[] = [
  { name: 'the running turn ends', fire: async (made, queue) => { const open = await holding(made); await queue(); open(); return made } },
  { name: 'a result step ends', fire: async (made, queue) => {
    const member: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '도윤', brief: '주차 요금 알아보기', botId: 'doyun', lookup: true, background: true, state: 'done', result: '주차는 시간당 삼천 원이에요 https://park.example', sessionKey: 'team-x-m1', hiredAt: new Date().toISOString() }
    const team: TaskTeam = { members: [member], hires: 1, maxHires: 8, maxDepth: 3, big: false }
    const task = await createTask(made.world.paths, '주차 요금 알아봐 줘', BOT)
    await updateTask(made.world.paths, task.id, t => { t.state = 'waiting'; t.turns = 1; t.answered = true; t.result = '도윤한테 맡겼어요.'; t.awaitingEmployees = true; t.team = team })
    const open = made.hold()
    void made.world.runner.report(task.id, CHANNEL)
    await vi.waitFor(() => expect(made.world.sent.at(-1)?.extra?.report).toBe(true))
    await queue(); open(); return made
  } },
  { name: 'the running turn is stopped', drops: ['user'], fire: async (made, queue) => { const open = await holding(made); await queue(); await made.world.runner.stopChannel(CHANNEL); open(); return made } },
  { name: 'an approval card is answered', fire: async (made, queue) => {
    const waits = await parked(made)
    const open = await holding(made)
    await queue()
    await made.world.call('tasks:decide', waits.task, waits.card, 'approve')
    open(); return made
  } },
  { name: 'a typed answer takes over a parked task', fire: async (made, queue) => {
    await parked(made)
    const open = await holding(made)
    await queue()
    await made.world.runner.accept(said('네, 그대로 보내 주세요'), 'user')
    open(); return made
  } },
  { name: 'a chain it works for is stopped at its root', fire: async (made, queue) => {
    const job = await createTask(made.world.paths, '여럿에게 나눠 맡긴 일', SENDER)
    await updateTask(made.world.paths, job.id, t => { t.state = 'waiting'; t.turns = 1; t.awaitingEmployees = true })
    const open = made.hold(), before = made.world.sent.length
    await asked(made.world.paths, '멈출', job.id)
    void made.world.runner.wake(BOT)
    await vi.waitFor(() => expect(made.world.sent).toHaveLength(before + 1))
    await queue()
    await made.world.runner.stopChannel(botChannel(SENDER))
    expect((await listTasks(made.world.paths)).filter(task => task.botId === BOT && task.from?.job === job.id).map(task => task.state)).toEqual(['stopped'])
    open(); return made
  } },
  { name: 'the speaker before it in a group round is done, so its hold is lifted', fire: async (made, queue) => {
    await seated(made.world.paths)
    const open = made.hold(), before = made.world.sent.length
    const ahead = await made.world.runner.accept({ engineId: '', botId: SENDER, channel: place('group-round', SENDER).channel, message: '먼저 말할 차례', history: [] }, 'user', { room: 'group-round' })
    await vi.waitFor(() => expect(made.world.sent).toHaveLength(before + 1))
    await made.world.runner.accept({ ...said('다음 말할 차례'), channel: place('group-round', BOT).channel }, 'user', { room: 'group-round', after: { botId: SENDER, id: ahead.id! } })
    await queue()
    expect(made.world.runner.activeChannels()).toEqual([botChannel(SENDER), place('group-round', SENDER).channel])
    open(); return made
  } },
  { name: 'the speaker before it in a group round stays busy elsewhere and is passed', fire: async (made, queue) => {
    await seated(made.world.paths)
    const open = made.hold(), before = made.world.sent.length
    void made.world.runner.accept({ engineId: '', botId: SENDER, channel: botChannel(SENDER), message: '자기 방에서 하던 일', history: [] }, 'user')
    await vi.waitFor(() => expect(made.world.sent).toHaveLength(before + 1))
    const ahead = await made.world.runner.accept({ engineId: '', botId: SENDER, channel: place('group-round', SENDER).channel, message: '먼저 말할 차례', history: [] }, 'user', { room: 'group-round' })
    await made.world.runner.accept({ ...said('다음 말할 차례'), channel: place('group-round', BOT).channel }, 'user', { room: 'group-round', after: { botId: SENDER, id: ahead.id! } })
    await queue()
    expect(made.world.runner.activeChannels()).toEqual([botChannel(SENDER)])
    await vi.advanceTimersByTimeAsync(HOLD_DEFER_MS + 10)
    await vi.waitFor(async () => expect((await openItems(made.world.paths, BOT)).filter(item => item.state === 'queued')).toHaveLength(0))
    open(); return made
  } },
  { name: 'the app restarts', fire: async (made, queue) => { await holding(made); await queue(); const next = await made.restart(); await next.world.runner.resume(); return next } },
  { name: 'an item lands on a free channel', fire: async (made, queue) => { await queue(true); await made.world.runner.accept({ ...said('마지막에 온 예약'), scheduled: true }, 'scheduled'); return made } },
]

for (const trigger of TRIGGERS) for (const first of KINDS) for (const second of KINDS) {
  if (first === second) continue
  it(`when ${trigger.name}, a queued ${first} and a queued ${second} start in the order of the rule`, async () => {
    const made = await desk()
    const ids: Partial<Record<InboxKind, string>> = {}
    const after = await trigger.fire(made, async direct => { ids[first] = await (direct ? raw(made, first, 'ㄱ') : ORDER_TRIGGERS[first](made, 'ㄱ')); ids[second] = await (direct ? raw(made, second, 'ㄴ') : ORDER_TRIGGERS[second](made, 'ㄴ')) })
    const expected = [first, second].filter(kind => !trigger.drops?.includes(kind)).sort((a, b) => KINDS.indexOf(a) - KINDS.indexOf(b)).map(kind => ids[kind]!)
    await vi.waitFor(async () => {
      expect(after.starts.filter(id => Object.values(ids).includes(id))).toEqual(expected)
      expect(await openItems(after.world.paths, BOT)).toEqual([])
    })
    expect(after.world.runner.activeChannels()).toEqual([])
  })
}

it('the kinds drain in the order of the rule, whatever order they were queued in', async () => {
  expect(KINDS).toEqual(['user', 'bot_reply', 'bot', 'scheduled'])
  const made = await desk()
  const open = await holding(made)
  const ids: string[] = []
  for (const kind of [...KINDS].reverse()) ids.unshift(await ORDER_TRIGGERS[kind](made, 'ㄷ'))
  open()
  await vi.waitFor(() => expect(made.starts.slice(1)).toEqual(ids))
})

it('a message of the person queued while a result step is owed is answered before the result step', async () => {
  const order: string[] = []
  let open = (): void => undefined
  const world: World = await setup(async (request, turn, extra) => {
    if (turn === 1) {
      await updateTask(world.paths, (await listTasks(world.paths)).at(-1)!.id, t => { t.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '세아', brief: '회식 장소 후보', botId: 'sea', lookup: true, background: true, state: 'working', sessionKey: 'team-x-m1', hiredAt: new Date().toISOString() }], hires: 1, maxHires: 8, maxDepth: 3, big: false } })
      return done('세아한테 맡겼어요.')
    }
    if (turn === 2) await new Promise<void>(resolve => { open = resolve })
    order.push(extra?.report ? 'result step' : request.message)
    return done(extra?.report ? '세아가 세 곳 골라 왔어요.' : '네, 알겠어요.')
  })
  await world.chat('회식 장소 세아한테 맡겨 줘')
  const job = (await listTasks(world.paths))[0]!
  const busy = world.chat('그리고 오늘 몇 시에 끝나?')
  await vi.waitFor(() => expect(world.sent).toHaveLength(2))
  await updateTask(world.paths, job.id, t => { Object.assign(t.team!.members[0]!, { state: 'done', result: '을지로 세 곳이에요 https://eat.example' }) })
  void world.runner.report(job.id, CHANNEL)
  await vi.waitFor(async () => expect((await openItems(world.paths, BOT)).map(item => item.id)).toContain(owedItemId(job.id)))
  await expect(world.chat('아 인원은 여덟 명이야')).resolves.toEqual({ queued: true })
  open()
  await busy
  await vi.waitFor(() => expect(order).toEqual(['그리고 오늘 몇 시에 끝나?', '아 인원은 여덟 명이야', 'result step']))
  await vi.waitFor(async () => expect((await listTasks(world.paths)).find(t => t.id === job.id)).toMatchObject({ state: 'done', result: '세아가 세 곳 골라 왔어요.' }))
})
