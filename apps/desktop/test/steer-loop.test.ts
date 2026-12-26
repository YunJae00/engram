import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { done, setup } from './task-runner-fixture.js'
import { readResume, turnRecord } from '../src/main/record-store.js'
import { addUnread, changeTasks, createTask, formatAsk, listTasks, runBot, updateTask, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { makePart, openWorld } from '../src/main/answer.js'
import { rebriefLine, tellLine, teamRunner, type TurnKit } from '../src/main/team-runner.js'
import { botChannel } from '../src/shared/place.js'
import { createBotThreads } from '../src/renderer/src/lib/botThreads.js'

it('preserves an input arriving after the turn snapshot for the next model call', async () => {
  const t = await setup(async () => done('Done'))
  const job = await createTask(t.paths, 'Sort the receipts', 'one')
  await updateTask(t.paths, job.id, x => { x.state = 'running' })
  const note = (text: string) => changeTasks(t.paths, tasks => { addUnread(tasks.find(one => one.id === job.id)!, text) })
  await note('First instruction')
  const delivered = await readResume(t.paths, 'one', [])
  await note('Late instruction')
  await turnRecord(t.paths, 'one', 'Sort the receipts').end({ answer: 'First instruction recorded', steps: [], fellBack: false }, delivered.unread)
  expect((await readResume(t.paths, 'one', [])).unread).toEqual(['Late instruction'])
})

it('lists an instruction that waits once, however often its queue is read, and shows it once', () => {
  const store = createBotThreads('one')
  store.begin('one', 'Fill in the form')
  store.noteUser('one', 'Do not submit')
  store.seatUser('one', 'Do not submit', 'i-late', true)
  for (let i = 0; i < 2; i++) store.setWaiting('one', ['i-late'])
  expect(store.thread('one').waiting).toEqual(['i-late'])
  expect(store.thread('one').messages.filter(m => m.text === 'Do not submit')).toEqual([expect.objectContaining({ role: 'user', inbox: 'i-late' })])
})

it('never creates another task or consumes a question when its answer event comes twice', async () => {
  const t = await setup(async () => ({ ...done('Which account?'), asked: true }))
  const store = createBotThreads('one')
  await t.chat('Find the report')
  const waiting = await t.settle('waiting')
  for (let i = 0; i < 2; i++) store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Which account?' })
  expect(store.thread('one').waiting).toEqual([])
  expect(t.sent).toHaveLength(1)
  expect(waiting.turns).toBe(1)
  expect(t.notified).toEqual(['waiting: Find the report'])
})

const BEFORE = '3층 회의실 이번 주 예약 현황 정리'
const AFTER = '3층 말고 5층 회의실 이번 주 예약 현황 정리'

async function steeredPart(shape: 'claude' | 'codex', kind: 'helper' | 'own', where: 'model' | 'tool', how: 'replace' | 'tell' = 'replace') {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const root = await mkdtemp(join(temporary, 'steer-part-'))
  const pids = new Map<string, number>(), calls: { session: string; pid: number }[] = [], heard: string[] = [], closed: string[] = []
  let pid = 4000, waiting = (): void => {}, release = (): void => {}
  const reached = new Promise<void>(go => { waiting = go }), gate = new Promise<void>(go => { release = go })
  const rooms: AgentTool = { name: 'room_list', description: 'rooms', argsSchema: { type: 'object', properties: {} }, acts: false, effect: 'read', run: async () => { waiting(); await gate; return '5층 회의실 네 곳' } }
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    const session = job.sessionKey ?? ''
    if (!pids.has(session)) pids.set(session, ++pid)
    calls.push({ session, pid: pids.get(session)! })
    if (calls.length > 1) return { answer: heard.join('').includes(AFTER) ? '5층 회의실은 이번 주 화요일 오후만 비어 있어요.' : '3층 회의실은 이번 주 내내 차 있어요.' }
    let said: string
    if (where === 'model') said = await new Promise<string>(take => { job.onSteerable?.(async text => { take(text); return true }); waiting() })
    else { job.onSteerable?.(async () => false); said = String(await job.tools.find(tool => tool.name === 'room_list')!.run({})) }
    job.onSteerable?.(null)
    heard.push(said)
    const text = said.includes(AFTER) ? '5층 회의실은 이번 주 화요일 오후만 비어 있어요.' : '3층 회의실은 이번 주 내내 차 있어요.'
    if (kind === 'helper') await job.tools.find(tool => tool.name === 'hand_back')!.run({ items: [{ text, sources: ['https://rooms.example/week'] }], status: 'done' })
    return { answer: text }
  }
  const engine = { id: shape, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools } as unknown as Engine
  try {
    const world = await openWorld(root, engine), channel = botChannel(world.botId)
    const task = await createTask(world.paths, '회의실 예약 현황 알려줘', world.botId)
    await updateTask(world.paths, task.id, t => { t.state = 'running'; t.turns = 1 })
    const team = teamRunner({ paths: world.paths, askFor: () => undefined, closeSession: key => { closed.push(key); pids.delete(key) }, endLane: () => undefined, step: () => undefined, changed: () => undefined })
    const reported: string[] = []
    team.reportTo((_channel, id) => { reported.push(id) })
    const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async () => [rooms], make: job => makePart(world, job.what, job, [rooms]) }
    const use = async (name: string, args: Record<string, unknown>) => JSON.parse(await team.tools(channel, kit, () => undefined).find(tool => tool.name === name)!.run(args, { task: '' })) as Record<string, unknown>
    const members = async () => (await listTasks(world.paths)).find(one => one.id === task.id)!.team!.members
    await use(kind === 'own' ? 'build' : 'assign', kind === 'own' ? { what: BEFORE } : { ask: BEFORE, parts: [{ brief: BEFORE, make: true }] })
    await reached
    const steer = await use('steer', how === 'tell' ? { ask: BEFORE, tell: AFTER } : { ask: AFTER, job: 'm1', replace: [{ brief: AFTER, make: true }] })
    release()
    await vi.waitFor(() => expect(reported).toEqual([task.id]))
    const [m, ...rest] = await members()
    return { steer, heard: heard.join('\n').split(AFTER).length - 1, line: heard.join('\n').includes(how === 'tell' ? tellLine(AFTER) : rebriefLine(AFTER)) && !/just wrote|Answer them/.test(heard.join('\n')), calls: calls.length > 0, sessions: new Set(calls.map(one => `${one.session}#${one.pid}`)).size, closed, others: rest.length, part: { id: m!.id, state: m!.state, brief: m!.brief, said: m!.handBack?.items[0]?.text ?? m!.result } }
  } finally { await rm(root, { recursive: true, force: true }) }
}

for (const kind of ['helper', 'own'] as const) {
  for (const where of ['model', 'tool'] as const) {
    it(`a ${kind} part steered during its ${where === 'model' ? 'model call' : 'host tool'} gets the new brief once in the same session, keeps its id and lands one result from the new brief, on both engine shapes`, async () => {
      const claude = await steeredPart('claude', kind, where), codex = await steeredPart('codex', kind, where)
      expect(claude).toEqual({ steer: { started: [], changedInPlace: [expect.any(String)], runs: expect.any(String) }, heard: 1, line: true, calls: true, sessions: 1, closed: [], others: 0, part: { id: 'm1', state: 'done', brief: AFTER, said: '5층 회의실은 이번 주 화요일 오후만 비어 있어요.' } })
      expect(codex).toEqual(claude)
    })
  }
}

for (const kind of ['helper', 'own'] as const) {
  for (const where of ['model', 'tool'] as const) {
    it(`a line for everyone reaches a ${kind} part during its ${where === 'model' ? 'model call' : 'host tool'} once in the same session; the part keeps its id and its brief gains the line, on both engine shapes`, async () => {
      const claude = await steeredPart('claude', kind, where, 'tell'), codex = await steeredPart('codex', kind, where, 'tell')
      expect(claude).toEqual({ steer: { told: [expect.any(String)] }, heard: 1, line: true, calls: true, sessions: 1, closed: [], others: 0, part: { id: 'm1', state: 'done', brief: `${BEFORE}\n${AFTER}`, said: '5층 회의실은 이번 주 화요일 오후만 비어 있어요.' } })
      expect(codex).toEqual(claude)
    })
  }
}

async function lateSteer(shape: 'claude' | 'codex', kind: 'helper' | 'own', when: 'returned' | 'handing' | 'asking') {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const root = await mkdtemp(join(temporary, 'late-steer-'))
  const prompts: string[] = [], results: string[] = [], pids = new Map<string, number>(), processes = new Set<number>()
  let pid = 5000, returned = (): void => {}, steered = (): void => {}, steerNow = async (): Promise<Record<string, unknown>> => ({})
  const back = new Promise<void>(go => { returned = go }), applied = new Promise<void>(go => { steered = go })
  const answerOf = (heard: string): string => heard.includes(AFTER) ? '5층 회의실은 이번 주 화요일 오후만 비어 있어요.' : '3층 회의실은 이번 주 내내 차 있어요.'
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    const session = job.sessionKey ?? ''
    if (!pids.has(session)) pids.set(session, ++pid)
    processes.add(pids.get(session)!)
    const close = (): void => { pids.delete(session) }
    job.signal?.addEventListener('abort', close, { once: true })
    try { return await call(job) } finally { job.signal?.removeEventListener('abort', close) }
  }
  const call = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    prompts.push(job.prompt)
    let text = answerOf(prompts.join('\n'))
    if (when === 'asking' && prompts.length === 1) { await job.tools.find(tool => tool.name === 'ask_person')!.run({ question: '몇 층 회의실을 볼까요?' }, { task: '' }); return { answer: '몇 층 회의실을 볼까요?' } }
    if (kind === 'helper') {
      const handBack = job.tools.find(tool => tool.name === 'hand_back')!
      if (when === 'handing' && prompts.length === 1) { returned(); await applied }
      const said = String(await handBack.run({ items: [{ text, sources: ['https://rooms.example/week'] }], status: 'done' }))
      results.push(said)
      if (said.includes(AFTER)) { text = answerOf(said); results.push(String(await handBack.run({ items: [{ text, sources: ['https://rooms.example/week'] }], status: 'done' }))) }
    }
    return { answer: text }
  }
  const engine = { id: shape, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools } as unknown as Engine
  let first = when !== 'handing'
  const held = async <T>(work: Promise<T>): Promise<T> => { try { return await work } finally { if (first) { first = false; returned(); await applied } } }
  try {
    const world = await openWorld(root, engine), channel = botChannel(world.botId)
    const task = await createTask(world.paths, '회의실 예약 현황 알려줘', world.botId)
    await updateTask(world.paths, task.id, t => { t.state = 'running'; t.turns = 1 })
    const team = teamRunner({ paths: world.paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run: (deps, prompt, options) => held(runBot(deps, prompt, options)) })
    const reported: string[] = []
    team.reportTo((_channel, id) => { reported.push(id) })
    const ask: AgentTool = { name: 'ask_person', effect: 'act', acts: false, facts: true, description: 'Ask the person.', argsSchema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] }, run: async args => formatAsk(String(args['question']), []) }
    const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async () => [ask], make: job => held(makePart(world, job.what, job, [ask])) }
    const use = async (name: string, args: Record<string, unknown>) => JSON.parse(await team.tools(channel, kit, () => undefined).find(tool => tool.name === name)!.run(args, { task: '' })) as Record<string, unknown>
    steerNow = () => use('steer', { ask: AFTER, job: 'm1', replace: [{ brief: AFTER, make: true }] })
    const started = use(kind === 'own' ? 'build' : 'assign', kind === 'own' ? { what: BEFORE } : { ask: BEFORE, parts: [{ brief: BEFORE, make: true }] })
    await back
    const steer = await steerNow()
    steered()
    await started
    await vi.waitFor(() => expect(reported).toEqual([task.id]))
    const parts = (await listTasks(world.paths)).find(one => one.id === task.id)!.team!.members.map(m => ({ id: m.id, state: m.state, brief: m.brief, said: m.handBack?.items[0]?.text ?? m.result }))
    return { steer, told: prompts.slice(1), heard: results.join('\n').split(AFTER).length - 1, processes: processes.size, parts }
  } finally { await rm(root, { recursive: true, force: true }) }
}

const NEW_ANSWER = '5층 회의실은 이번 주 화요일 오후만 비어 있어요.'

it('an own part steered after its model call returned and before it is marked done works the new brief in the same process and lands one result from it, on both engine shapes', async () => {
  const claude = await lateSteer('claude', 'own', 'returned'), codex = await lateSteer('codex', 'own', 'returned')
  expect(claude).toEqual({ steer: { started: [], changedInPlace: [expect.any(String)], runs: expect.any(String) }, told: [expect.stringContaining(AFTER)], heard: 0, processes: 1, parts: [{ id: 'm1', state: 'done', brief: AFTER, said: NEW_ANSWER }] })
  expect(codex).toEqual(claude)
})

it('a helper whose hand-back ended its work is taken off by a later steer and the new brief starts as a new part, never a restart of the closed one, on both engine shapes', async () => {
  const claude = await lateSteer('claude', 'helper', 'returned'), codex = await lateSteer('codex', 'helper', 'returned')
  expect(claude).toEqual({ steer: { started: [{ part: expect.any(String) }], takenOff: [expect.any(String)], runs: expect.any(String) }, told: [expect.stringContaining(AFTER)], heard: 0, processes: 2, parts: [expect.objectContaining({ id: 'm1', state: 'released', brief: BEFORE }), { id: expect.not.stringMatching(/^m1$/), state: 'done', brief: AFTER, said: NEW_ANSWER }] })
  expect(codex).toEqual(claude)
})

it('a part steered while its question to the person is finishing reads the new brief in the same process and lands one result from it, helpers and own parts, on both engine shapes', async () => {
  for (const kind of ['helper', 'own'] as const) {
    const claude = await lateSteer('claude', kind, 'asking'), codex = await lateSteer('codex', kind, 'asking')
    expect(claude).toEqual({ steer: { started: [], changedInPlace: [expect.any(String)], runs: expect.any(String) }, told: [expect.stringContaining(AFTER)], heard: 0, processes: 1, parts: [{ id: 'm1', state: 'done', brief: AFTER, said: NEW_ANSWER }] })
    expect(codex).toEqual(claude)
  }
})

it('a helper steered while it hands back reads the new brief once with the hand-back result in the same process and hands back the new answer, on both engine shapes', async () => {
  const claude = await lateSteer('claude', 'helper', 'handing'), codex = await lateSteer('codex', 'helper', 'handing')
  expect(claude).toEqual({ steer: { started: [], changedInPlace: [expect.any(String)], runs: expect.any(String) }, told: [], heard: 1, processes: 1, parts: [{ id: 'm1', state: 'done', brief: AFTER, said: NEW_ANSWER }] })
  expect(codex).toEqual(claude)
})

const POTTERY = 'find 2 news items about pottery from this week\npottery fair notices'
const SAILING = 'find 3 news items about sailing from this week\nharbour regatta notices'

async function steeredLookup(shape: 'claude' | 'codex') {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const root = await mkdtemp(join(temporary, 'steer-lookup-'))
  const queries: string[] = [], opened: { url: string; task: string }[] = [], rounds: { queries: string[]; opened: { url: string; task: string }[] }[] = []
  let waiting = (): void => {}
  const reached = new Promise<void>(go => { waiting = go })
  const rows = ['- Pottery fair opens — https://clay.example/fair — stalls this weekend', '- Pottery kiln notices — https://clay.example/kiln — firing times', '- Sailing regatta entries — https://sea.example/regatta — open now', '- Harbour sailing club news — https://sea.example/club — new moorings']
  const search: AgentTool = { name: 'search_web', description: 'search', argsSchema: { type: 'object', properties: {} }, acts: false, effect: 'read', run: async args => {
    const query = String(args['query'])
    queries.push(query)
    return query.endsWith(' news') ? [`results for "${query}" at https://search.example/?q=${encodeURIComponent(query)}:`, 'The first 1 are from the last 7 days.', ...rows].join('\n') : 'that did not work: no results'
  } }
  const open: AgentTool = { name: 'open_page', description: 'open', argsSchema: { type: 'object', properties: {} }, acts: false, effect: 'read', run: async (args, context) => { opened.push({ url: String(args['url']), task: String(context.task) }); return `page "${String(args['url'])}"\n\nnotes` } }
  const round = async (job: ToolSessionJob, query: string): Promise<void> => {
    queries.length = 0; opened.length = 0
    await job.tools.find(tool => tool.name === 'search_web')!.run({ query }, { task: '' })
    rounds.push({ queries: [...queries], opened: [...opened].sort((a, b) => a.url.localeCompare(b.url)) })
  }
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    await round(job, 'pottery news')
    await new Promise<string>(take => { job.onSteerable?.(async text => { take(text); return true }); waiting() })
    job.onSteerable?.(null)
    await round(job, 'sailing news')
    const items = ['Regatta entries are open this week.', 'The harbour club added moorings.', 'Sailing lessons start Saturday.'].map(text => ({ text, sources: ['https://sea.example/regatta'] }))
    await job.tools.find(tool => tool.name === 'hand_back')!.run({ items, status: 'done' })
    return { answer: items.map(item => item.text).join('\n') }
  }
  const engine = { id: shape, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools } as unknown as Engine
  try {
    const world = await openWorld(root, engine), channel = botChannel(world.botId)
    const task = await createTask(world.paths, 'sailing and pottery news', world.botId)
    await updateTask(world.paths, task.id, t => { t.state = 'running'; t.turns = 1 })
    const team = teamRunner({ paths: world.paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined })
    const reported: string[] = []
    team.reportTo((_channel, id) => { reported.push(id) })
    const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async () => [search, open] }
    const use = async (name: string, args: Record<string, unknown>) => JSON.parse(await team.tools(channel, kit, () => undefined).find(tool => tool.name === name)!.run(args, { task: '' })) as Record<string, unknown>
    await use('assign', { ask: POTTERY, parts: [{ brief: POTTERY }] })
    await reached
    await use('steer', { ask: SAILING, job: 'm1', replace: [{ brief: SAILING }] })
    await vi.waitFor(() => expect(reported).toEqual([task.id]))
    const [m] = (await listTasks(world.paths)).find(one => one.id === task.id)!.team!.members
    return { rounds, part: { id: m!.id, brief: m!.brief, items: m!.handBack?.items.length } }
  } finally { await rm(root, { recursive: true, force: true }) }
}

it('a working lookup helper steered to a new topic ranks pages, checks the count and searches again by the new brief, on both engine shapes', async () => {
  const claude = await steeredLookup('claude'), codex = await steeredLookup('codex')
  expect(claude).toEqual({
    rounds: [
      { queries: ['pottery news', 'pottery fair notices'], opened: [{ url: 'https://clay.example/fair', task: POTTERY }, { url: 'https://clay.example/kiln', task: POTTERY }] },
      { queries: ['sailing news', 'harbour regatta notices'], opened: [{ url: 'https://sea.example/club', task: SAILING }, { url: 'https://sea.example/regatta', task: SAILING }] },
    ],
    part: { id: 'm1', brief: SAILING, items: 3 },
  })
  expect(codex).toEqual(claude)
})

const KITES = 'find 2 kite festivals this month'
const LANTERNS = 'find 2 lantern festivals this month'

async function steeredAfterKeepLooking(shape: 'claude' | 'codex') {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const root = await mkdtemp(join(temporary, 'steer-candidate-'))
  const told: string[] = []
  let waiting = (): void => {}, calls = 0
  const reached = new Promise<void>(go => { waiting = go })
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    calls++
    if (calls === 1) {
      told.push(String(await job.tools.find(tool => tool.name === 'hand_back')!.run({ items: [{ text: 'The harbour kite festival is on Saturday.', sources: ['https://kites.example/harbour'] }], status: 'partial' }, { task: '' })))
      return { answer: '' }
    }
    if (calls === 2) {
      await new Promise<string>(take => { job.onSteerable?.(async text => { take(text); return true }); waiting() })
      job.onSteerable?.(null)
    }
    return { answer: 'The river lantern walk opens on Friday.' }
  }
  const engine = { id: shape, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools } as unknown as Engine
  try {
    const world = await openWorld(root, engine), channel = botChannel(world.botId)
    const task = await createTask(world.paths, 'festivals this month', world.botId)
    await updateTask(world.paths, task.id, t => { t.state = 'running'; t.turns = 1 })
    const team = teamRunner({ paths: world.paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined })
    const reported: string[] = []
    team.reportTo((_channel, id) => { reported.push(id) })
    const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async () => [] }
    const use = async (name: string, args: Record<string, unknown>) => JSON.parse(await team.tools(channel, kit, () => undefined).find(tool => tool.name === name)!.run(args, { task: '' })) as Record<string, unknown>
    await use('assign', { ask: KITES, parts: [{ brief: KITES, want: 2 }] })
    await reached
    await use('steer', { ask: LANTERNS, job: 'm1', replace: [{ brief: LANTERNS, want: 2 }] })
    await vi.waitFor(() => expect(reported).toEqual([task.id]))
    const [m] = (await listTasks(world.paths)).find(one => one.id === task.id)!.team!.members
    return { keptLooking: told.map(one => JSON.parse(one).keepLooking), part: { id: m!.id, brief: m!.brief, state: m!.state, handBack: m!.handBack } }
  } finally { await rm(root, { recursive: true, force: true }) }
}

it('a helper told to keep looking and then steered never hands its old brief\'s items back as the new brief\'s result, on both engine shapes', async () => {
  const claude = await steeredAfterKeepLooking('claude'), codex = await steeredAfterKeepLooking('codex')
  expect(claude).toEqual({ keptLooking: [true], part: { id: 'm1', brief: LANTERNS, state: 'done', handBack: undefined } })
  expect(codex).toEqual(claude)
})
