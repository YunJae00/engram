import { createHash } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { expect, it, vi } from 'vitest'
import { appendBotTurn, enqueue, inboxFile, inboxTurnKey, listTasks, openItems, readBotTranscript, owedItemId, updateTask, type TeamMember } from 'core'
import type { TurnOutcome } from '../src/main/task-runner.js'
import { done, setup } from './task-runner-fixture.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { waitLine } from '../src/main/worker-pool.js'

fakeClockEach()

type World = Awaited<ReturnType<typeof setup>>
const BOT = 'bot-1', CHANNEL = `bot-${BOT}`
const said = (message: string, more: Record<string, unknown> = {}) => ({ engineId: '', botId: BOT, channel: CHANNEL, message, history: [], ...more })
const due = (message: string) => said(message, { scheduled: true })
const member = (state: TeamMember['state'], more: Partial<TeamMember> = {}): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: '나래', brief: '강의실 대관 조건', botId: 'narae', lookup: true, background: true, state, sessionKey: 'team-x-m1', hiredAt: new Date().toISOString(), ...more })
const gate = () => { let open = (): void => undefined; const wait = new Promise<void>(resolve => { open = resolve }); return { open, wait } }
const queued = async (world: World) => (await openItems(world.paths, BOT)).map(item => [item.kind, item.state, item.text])
const garbage = Buffer.from('{"items":[{"id":"i-1","botId', 'utf8')

async function held(reply: (message: string, report: boolean) => TurnOutcome = () => done('했어요')) {
  const first = gate()
  const world: World = await setup(async (request, turn, extra) => { if (turn === 1) await first.wait; return reply(request.message, !!extra?.report) })
  const running = world.chat('지난달 지출 정리해 줘')
  await vi.waitFor(() => expect(world.sent).toHaveLength(1))
  return { world, running, open: first.open }
}

it('a schedule that comes due while the bot works is queued, throws nothing, and runs by itself afterwards', async () => {
  const { world, running, open } = await held()
  const accepted = await world.runner.accept(due('아침 뉴스 세 줄 요약'), 'scheduled')
  expect(accepted.queued).toBe(true)
  expect(await queued(world)).toEqual([['user', 'claimed', '지난달 지출 정리해 줘'], ['scheduled', 'queued', '아침 뉴스 세 줄 요약']])
  expect(world.sent).toHaveLength(1)
  let began = false
  void accepted.started.then(() => { began = true })
  await vi.waitFor(() => expect(world.events.some(event => event.type === 'inbox:changed' && event.botId === BOT)).toBe(true))
  expect(began).toBe(false)
  open()
  await expect(running).resolves.toEqual({ queued: false })
  await accepted.done
  expect(began).toBe(true)
  expect(world.sent.map(one => [one.request.message, !!one.request.scheduled])).toEqual([['지난달 지출 정리해 줘', false], ['아침 뉴스 세 줄 요약', true]])
  expect(world.sent[0]!.extra?.background).toBeUndefined()
  expect(world.sent[1]!.extra?.background).toBe(true)
  expect((await listTasks(world.paths)).map(task => [task.state, !!task.scheduled])).toEqual([['done', false], ['done', true]])
  expect(world.events.filter(event => event.type === 'chat:error')).toEqual([])
  await vi.waitFor(async () => expect(await queued(world)).toEqual([]))
})

it('two schedules queued behind a turn run one after the other in the order they came due', async () => {
  const { world, running, open } = await held()
  const early = await world.runner.accept(due('주간 회의록 모아 두기'), 'scheduled')
  await vi.advanceTimersByTimeAsync(5)
  const late = await world.runner.accept(due('받은 편지함 정리'), 'scheduled')
  expect([early.queued, late.queued]).toEqual([true, true])
  open()
  await running
  await late.done
  expect(world.sent.map(one => one.request.message)).toEqual(['지난달 지출 정리해 줘', '주간 회의록 모아 두기', '받은 편지함 정리'])
})

it('the same schedule queued twice is one item, so a restart does not run it twice', async () => {
  const { world, running, open } = await held()
  await world.runner.accept(due('약 먹을 시간 알림'), 'scheduled', { id: 'scheduled:k-7' })
  const again = await world.runner.accept(due('약 먹을 시간 알림'), 'scheduled', { id: 'scheduled:k-7' })
  expect(again.id).toBe('scheduled:k-7')
  expect((await queued(world)).filter(([kind]) => kind === 'scheduled')).toHaveLength(1)
  open()
  await running
  await again.done
  expect(world.sent.filter(one => one.request.scheduled)).toHaveLength(1)
})

it('a result step that was owed when the app quit runs once after the restart', async () => {
  const before: World = await setup(async (_request, turn) => {
    if (turn === 1) { await updateTask(before.paths, (await listTasks(before.paths)).at(-1)!.id, t => { t.team = { members: [member('working')], hires: 1, maxHires: 8, maxDepth: 3, big: false } }); return done('나래에게 부탁했어요.') }
    return new Promise<TurnOutcome>(() => undefined)
  })
  await before.chat('강의실 대관 조건 나래한테 알아봐 달라고 해')
  const job = (await listTasks(before.paths))[0]!
  void before.chat('그동안 회의 자료 목차 잡아 줘')
  await vi.waitFor(() => expect(before.sent).toHaveLength(2))
  await updateTask(before.paths, job.id, t => { Object.assign(t.team!.members[0]!, { state: 'done', result: '평일 저녁은 두 시간에 사만 원이에요 https://hall.example' }) })
  void before.runner.report(job.id, CHANNEL)
  await vi.waitFor(async () => expect((await openItems(before.paths, BOT)).map(item => [item.id, item.state])).toContainEqual([owedItemId(job.id), 'queued']))
  const after: World = await setup(async (_request, _turn, extra) => done(extra?.report ? '나래가 알아봤어요. 평일 저녁 두 시간에 사만 원이에요.' : '목차 잡았어요.'), undefined, before.paths)
  await after.runner.resume()
  await vi.waitFor(async () => expect((await listTasks(after.paths)).find(task => task.id === job.id)).toMatchObject({ state: 'done', result: '나래가 알아봤어요. 평일 저녁 두 시간에 사만 원이에요.' }))
  await vi.waitFor(async () => expect(await queued(after)).toEqual([]))
  await after.runner.resume()
  await vi.waitFor(() => expect(after.runner.activeChannels()).toEqual([]))
  expect(after.sent.filter(one => one.extra?.report)).toHaveLength(1)
  expect(after.sent.map(one => !!one.extra?.report)).toEqual([false, true])
})

it('a message the running step read is closed and never run as a turn of its own', async () => {
  const { world, running, open } = await held()
  const aside = await world.runner.accept(said('아 교통비는 빼고 계산해 줘'), 'user', { aside: true })
  expect(aside.queued).toBe(true)
  expect((await readBotTranscript(world.paths, BOT)).at(-1)).toMatchObject({ role: 'user', text: '아 교통비는 빼고 계산해 줘', aside: true, inbox: aside.id })
  await world.runner.read(BOT, aside.id!)
  expect(await queued(world)).toEqual([['user', 'claimed', '지난달 지출 정리해 줘']])
  expect((await readBotTranscript(world.paths, BOT)).at(-1)?.inbox).toBeUndefined()
  open()
  await running
  await vi.waitFor(() => expect(world.runner.activeChannels()).toEqual([]))
  expect(world.sent).toHaveLength(1)
})

it('a steering message the running step did not read is answered next and keeps its place in the thread', async () => {
  const { world, running, open } = await held(message => done(`답: ${message}`))
  await world.runner.accept(due('저녁 일기 쓰기 알림'), 'scheduled')
  const aside = await world.runner.accept(said('참, 식비는 따로 묶어 줘'), 'user', { aside: true })
  open()
  await running
  await aside.done
  await vi.waitFor(() => expect(world.runner.activeChannels()).toEqual([]))
  expect(world.sent.map(one => one.request.message)).toEqual(['지난달 지출 정리해 줘', '참, 식비는 따로 묶어 줘', '저녁 일기 쓰기 알림'])
  expect(world.sent[1]!.extra).toMatchObject({ stored: true })
  expect((await readBotTranscript(world.paths, BOT)).map(turn => [turn.role, turn.text, !!turn.aside, !!turn.inbox])).toEqual([
    ['user', '지난달 지출 정리해 줘', false, false], ['user', '참, 식비는 따로 묶어 줘', true, false], ['assistant', '답: 지난달 지출 정리해 줘', false, false], ['assistant', '답: 참, 식비는 따로 묶어 줘', false, false], ['assistant', '답: 저녁 일기 쓰기 알림', false, false],
  ])
})

it('a message that waited at the foot of the thread is stored there when its turn starts, after the answer that was running', async () => {
  const { world, running, open } = await held(message => done(`답: ${message}`))
  const waited = await world.runner.accept(said('그리고 교통비 합계도 알려 줘'), 'user')
  expect((await readBotTranscript(world.paths, BOT)).map(turn => [turn.text, !!turn.inbox])).toEqual([['지난달 지출 정리해 줘', false], ['그리고 교통비 합계도 알려 줘', true]])
  open()
  await running
  await waited.done
  await vi.waitFor(() => expect(world.runner.activeChannels()).toEqual([]))
  expect(world.sent[1]!.extra).toMatchObject({ stored: true })
  expect((await readBotTranscript(world.paths, BOT)).map(turn => [turn.role, turn.text, !!turn.inbox])).toEqual([['user', '지난달 지출 정리해 줘', false], ['assistant', '답: 지난달 지출 정리해 줘', false], ['user', '그리고 교통비 합계도 알려 줘', false], ['assistant', '답: 그리고 교통비 합계도 알려 줘', false]])
})

it('the person is told once, after two seconds, that a waiting message is next', async () => {
  const { world, running, open } = await held()
  await world.runner.accept(due('오전 브리핑'), 'scheduled')
  await world.runner.accept(said('이 표 좀 봐 줄래?'), 'user')
  const lines = () => world.events.flatMap(event => event.type === 'bot:step' ? [event.line] : [])
  await vi.advanceTimersByTimeAsync(1_900)
  expect(lines()).toEqual([])
  await vi.advanceTimersByTimeAsync(200)
  await vi.waitFor(() => expect(lines()).toEqual([waitLine(true)]))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(lines()).toEqual(['앞 일 끝나는 대로 바로 할게요.'])
  open()
  await running
})

it('a typed answer takes a parked task over and the parked item is closed', async () => {
  const world: World = await setup(async (_request, turn) => turn === 1 ? { answer: '어느 지점으로 잡을까요?', asked: true, unfinished: false, steps: 0 } : done('역삼점으로 잡았어요.'))
  await world.chat('내일 저녁 회식 자리 잡아 줘')
  const parked = (await openItems(world.paths, BOT))[0]!
  expect(parked).toMatchObject({ kind: 'user', state: 'waiting', attempts: 0 })
  expect(world.runner.activeChannels()).toEqual([])
  const task = (await listTasks(world.paths))[0]!
  expect(parked.taskId).toBe(task.id)
  await world.chat('역삼점으로 해 줘')
  expect((await listTasks(world.paths)).map(one => [one.id, one.state, one.result])).toEqual([[task.id, 'done', '역삼점으로 잡았어요.']])
  expect(world.sent[1]!.extra?.context).toContain('This message answers your question')
  await vi.waitFor(async () => expect(await queued(world)).toEqual([]))
  const file = JSON.parse(await readFile(inboxFile(world.paths, BOT), 'utf8')) as { items: { id: string; state: string; taskId?: string }[] }
  expect(file.items.map(item => [item.state, item.taskId])).toEqual([['done', task.id], ['done', task.id]])
})

it('a stop drops the messages of the person that were waiting, and a waiting schedule still runs', async () => {
  const { world, running, open } = await held()
  const typed = await world.runner.accept(said('그리고 그래프도 그려 줘'), 'user')
  const routine = await world.runner.accept(due('퇴근 전 할 일 점검'), 'scheduled')
  expect([typed.queued, routine.queued]).toEqual([true, true])
  await world.runner.stopChannel(CHANNEL)
  open()
  await running
  await routine.done
  await typed.done
  await vi.waitFor(async () => expect(await queued(world)).toEqual([]))
  expect(world.sent.map(one => one.request.message)).toEqual(['지난달 지출 정리해 줘', '퇴근 전 할 일 점검'])
  expect((await readBotTranscript(world.paths, BOT)).filter(turn => turn.inbox)).toEqual([])
  expect((await listTasks(world.paths)).map(task => task.state)).toEqual(['stopped', 'done'])
})

it('an unreadable inbox is set aside at launch and every waiting thing runs exactly once', async () => {
  const before: World = await setup(async (_request, turn) => {
    if (turn === 1) { await updateTask(before.paths, (await listTasks(before.paths)).at(-1)!.id, t => { t.team = { members: [member('working')], hires: 1, maxHires: 8, maxDepth: 3, big: false } }); return done('나래에게 부탁했어요.') }
    return new Promise<TurnOutcome>(() => undefined)
  })
  await before.chat('대관 조건은 나래에게 부탁해 줘')
  const job = (await listTasks(before.paths))[0]!
  void before.chat('초대장 문구 초안 써 줘')
  await vi.waitFor(() => expect(before.sent).toHaveLength(2))
  await vi.advanceTimersByTimeAsync(5)
  await before.runner.accept(said('참석자는 스무 명 정도야'), 'user')
  await before.runner.accept(due('점심 약속 알림'), 'scheduled', { id: 'scheduled:lunch' })
  await updateTask(before.paths, job.id, t => { Object.assign(t.team!.members[0]!, { state: 'done', result: '주말은 종일 이십만 원이에요 https://hall.example/weekend' }) })
  await writeFile(inboxFile(before.paths, BOT), garbage)

  const after: World = await setup(async (request, _turn, extra) => done(extra?.report ? '나래가 주말 조건 알아봤어요.' : `답: ${request.message.split('\n')[0]}`), undefined, before.paths)
  await after.runner.resume()
  await vi.waitFor(async () => expect((await listTasks(after.paths)).find(task => task.id === job.id)).toMatchObject({ state: 'done', result: '나래가 주말 조건 알아봤어요.' }))
  await vi.waitFor(async () => expect(await queued(after)).toEqual([]))
  const kept = (await readdir(dirname(inboxFile(after.paths, BOT)))).filter(name => name.includes('.corrupt-'))
  expect(kept).toHaveLength(1)
  expect((await readFile(`${dirname(inboxFile(after.paths, BOT))}/${kept[0]}`)).equals(garbage)).toBe(true)
  expect(after.sent.filter(one => one.extra?.report)).toHaveLength(1)
  expect(after.sent.filter(one => one.request.message === '참석자는 스무 명 정도야')).toHaveLength(1)
  expect(after.sent.filter(one => one.request.scheduled).map(one => one.request.message)).toEqual(['점심 약속 알림'])
  expect(after.sent.map(one => one.extra?.report ? 'result' : one.request.scheduled ? 'due' : one.request.message === '참석자는 스무 명 정도야' ? 'typed' : 'continued')).toEqual(['continued', 'typed', 'result', 'due'])
  expect(after.events.filter(event => event.type === 'chat:error')).toEqual([])
  expect((await readBotTranscript(after.paths, BOT)).filter(turn => turn.inbox || turn.unresolved)).toEqual([])
  await writeFile(inboxFile(after.paths, BOT), garbage)
  const again: World = await setup(async () => done('또 했어요'), undefined, after.paths)
  await again.runner.resume()
  await vi.advanceTimersByTimeAsync(50)
  expect(await queued(again)).toEqual([])
  expect(again.sent).toEqual([])
})

it('a queued message older than the newest 400 turns is still rebuilt and answered once', async () => {
  const first: World = await setup(async () => done('ok'))
  await appendBotTurn(first.paths, BOT, { role: 'user', text: '회의실 예약 화요일로 옮겨 줘', at: new Date().toISOString(), inbox: 'i-deep', key: inboxTurnKey('i-deep') })
  await first.runner.accept(due('아무 예약'), 'scheduled').then(accepted => accepted.done)
  await appendFile(`${dirname(dirname(inboxFile(first.paths, BOT)))}/bot-chats/${BOT}.jsonl`, `${Array.from({ length: 450 }, (_, i) => JSON.stringify({ role: i % 2 ? 'assistant' : 'user', text: `지난 이야기 ${i}`, at: new Date().toISOString() })).join('\n')}\n`)
  expect((await readBotTranscript(first.paths, BOT)).some(turn => turn.inbox)).toBe(false)
  await writeFile(inboxFile(first.paths, BOT), garbage)
  const world: World = await setup(async request => done(`답: ${request.message}`), undefined, first.paths)
  await world.runner.resume()
  await vi.waitFor(() => expect(world.sent.map(one => one.request.message.split('\n')[0])).toEqual(['회의실 예약 화요일로 옮겨 줘']))
  await vi.waitFor(async () => expect(await queued(world)).toEqual([]))
  expect((await readBotTranscript(world.paths, BOT, Infinity)).filter(turn => turn.inbox || turn.unresolved)).toEqual([])
  expect(world.sent).toHaveLength(1)
})

it('a reply waiting in the inbox runs as a result step of its job and never as a message', async () => {
  const { world, running, open } = await held()
  const added = await enqueue(world.paths, { id: 'reply:ghost-job:m1', botId: BOT, kind: 'bot_reply', text: '', replyTo: { botId: BOT, job: 'ghost-job', part: 'm1' }, reply: { state: 'done' } })
  expect(added.ok).toBe(true)
  open()
  await running
  await vi.waitFor(async () => expect(await queued(world)).toEqual([]))
  expect(world.sent.map(one => one.request.message)).toEqual(['지난달 지출 정리해 줘'])
  expect((await listTasks(world.paths)).map(task => task.goal)).toEqual(['지난달 지출 정리해 줘'])
  expect((JSON.parse(await readFile(inboxFile(world.paths, BOT), 'utf8')) as { items: { id: string; state: string }[] }).items.find(item => item.id === 'reply:ghost-job:m1')?.state).toBe('done')
  expect(world.events.filter(event => event.type === 'chat:error')).toEqual([])
})

it('a message that cannot be rebuilt stays marked until the person sends that message again', async () => {
  const first: World = await setup(async () => done('ok'))
  await appendBotTurn(first.paths, BOT, { role: 'user', text: '이 영수증 사진 합계 내 줘', at: new Date().toISOString(), attachments: ['3f2a9c1e-0000-4000-8000-00000000abcd-receipt.png'], inbox: 'i-lost', key: inboxTurnKey('i-lost') })
  await first.runner.accept(due('아무 예약'), 'scheduled').then(accepted => accepted.done)
  await writeFile(inboxFile(first.paths, BOT), garbage)
  const world: World = await setup(async request => done(`답: ${request.message}`), undefined, first.paths)
  await world.runner.resume()
  await vi.waitFor(async () => expect((await readBotTranscript(world.paths, BOT)).find(turn => turn.key === inboxTurnKey('i-lost'))).toMatchObject({ unresolved: true }))
  expect((await readBotTranscript(world.paths, BOT)).find(turn => turn.key === inboxTurnKey('i-lost'))?.inbox).toBeUndefined()
  expect((await readBotTranscript(world.paths, BOT)).find(turn => turn.key === inboxTurnKey('i-lost'))?.attachments).toBeUndefined()
  expect(await queued(world)).toEqual([])
  expect(world.sent).toEqual([])
  expect(world.events.filter(event => event.type === 'chat:error')).toEqual([])
  await appendBotTurn(world.paths, BOT, { role: 'user', text: '어제 회의록 어디 뒀더라', at: new Date().toISOString(), unresolved: true, key: inboxTurnKey('i-other') })
  const marked = async (): Promise<string[]> => (await readBotTranscript(world.paths, BOT)).filter(turn => turn.unresolved).map(turn => turn.text)
  await world.chat('모레 비 온대?')
  await world.chat('영수증 합계 다시 부탁해')
  expect(await marked()).toEqual(['이 영수증 사진 합계 내 줘', '어제 회의록 어디 뒀더라'])
  await world.chat(' 이 영수증 사진 합계 내 줘\n')
  await vi.waitFor(async () => expect(await marked()).toEqual(['어제 회의록 어디 뒀더라']))
  await world.chat('어제 회의록 어디 뒀더라')
  await vi.waitFor(async () => expect(await marked()).toEqual([]))
  expect(world.sent.map(one => one.request.message.trim())).toEqual(['모레 비 온대?', '영수증 합계 다시 부탁해', '이 영수증 사진 합계 내 줘', '어제 회의록 어디 뒀더라'])
})

it('when the recovery itself fails the bad file is left whole and nothing is claimed for that bot', async () => {
  const first: World = await setup(async () => done('ok'))
  await first.runner.accept(due('아무 예약'), 'scheduled').then(accepted => accepted.done)
  const file = inboxFile(first.paths, BOT)
  await writeFile(file, garbage)
  const blocked = `${file}.corrupt-${createHash('sha256').update(garbage).digest('hex').slice(0, 16)}`
  await mkdir(blocked)
  const world: World = await setup(async () => done('ok'), undefined, first.paths)
  await world.runner.resume()
  await expect(world.chat('들리나요?')).rejects.toThrow(/could not be read/)
  expect(world.sent).toEqual([])
  expect(world.runner.activeChannels()).toEqual([])
  expect((await readFile(file)).equals(garbage)).toBe(true)
  expect((await readdir(dirname(file))).filter(name => name.includes('.corrupt-'))).toEqual([basename(blocked)])
  expect([(await stat(blocked)).isDirectory(), await readdir(blocked)]).toEqual([true, []])
})

it('a schedule that runs while a question is open is its own task and never answers the question', async () => {
  const world: World = await setup(async (request, turn) => turn === 1 ? { answer: '어느 요일로 옮길까요?', asked: true, unfinished: false, steps: 0 } : done(`답: ${request.message}`))
  await world.chat('치과 예약 옮겨 줘')
  const asked = (await listTasks(world.paths))[0]!
  expect(asked).toMatchObject({ state: 'waiting', question: '어느 요일로 옮길까요?' })
  await world.runner.accept(due('오후 스트레칭 알림'), 'scheduled').then(accepted => accepted.done)
  expect((await listTasks(world.paths)).map(task => [task.goal, task.state, task.question])).toEqual([['치과 예약 옮겨 줘', 'waiting', '어느 요일로 옮길까요?'], ['오후 스트레칭 알림', 'done', undefined]])
  expect(world.sent[1]!.extra?.context ?? '').not.toContain('answers your question')
  expect(world.learned).toEqual([])
  expect((await openItems(world.paths, BOT)).map(item => [item.kind, item.state])).toEqual([['user', 'waiting']])
  await world.chat('목요일로 해 줘')
  expect((await listTasks(world.paths)).map(task => [task.goal, task.state])).toEqual([['치과 예약 옮겨 줘', 'done'], ['오후 스트레칭 알림', 'done']])
  expect(world.learned).toEqual([['어느 요일로 옮길까요?', '목요일로 해 줘']])
})

it('the approval slot that is lent to a friend\'s room is never lent in one of my own bots\' rooms', async () => {
  const world: World = await setup(async () => done('ok'))
  const lent = await world.runner.lend(BOT, BOT, '하늘', { words: '답해도 될까요?', url: 'engram://owner/haneul' }, 0, new AbortController().signal)
  expect(lent).toBe('cancel')
  expect(await listTasks(world.paths)).toEqual([])
  expect(world.runner.activeChannels()).toEqual([])
  expect(world.events.filter(event => event.type === 'bot:working')).toEqual([])
})

it('a message of files alone runs as one task named after its files and stays named when it cannot be rebuilt', async () => {
  const file = '3f2a9c1e-0000-4000-8000-00000000abcd-receipt.png'
  const first: World = await setup(async () => done('ok'))
  await first.runner.accept(said('', { attachments: [file] }), 'user').then(accepted => accepted.done)
  expect(first.sent.map(one => [one.request.message, one.request.attachments])).toEqual([['', [file]]])
  expect((await listTasks(first.paths)).map(task => [task.goal, task.state])).toEqual([['receipt.png', 'done']])
  await appendBotTurn(first.paths, BOT, { role: 'user', text: '', at: new Date().toISOString(), attachments: [file], inbox: 'i-lost', key: inboxTurnKey('i-lost') })
  await writeFile(inboxFile(first.paths, BOT), garbage)
  const world: World = await setup(async () => done('ok'), undefined, first.paths)
  await world.runner.resume()
  const lost = async () => (await readBotTranscript(world.paths, BOT)).find(turn => turn.key === inboxTurnKey('i-lost'))
  await vi.waitFor(async () => expect(await lost()).toMatchObject({ unresolved: true, text: 'receipt.png' }))
  await world.runner.accept(said('', { attachments: ['1c9e6679-7425-40de-944b-e07fc1f90ae7-map.png'] }), 'user').then(accepted => accepted.done)
  expect(await lost()).toMatchObject({ unresolved: true })
  await world.runner.accept(said('', { attachments: [file] }), 'user').then(accepted => accepted.done)
  await vi.waitFor(async () => expect((await lost())?.unresolved).toBeUndefined())
})
