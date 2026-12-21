import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { done, setup } from './task-runner-fixture.js'
import { readResume, turnRecord } from '../src/main/record-store.js'
import { addUnread, changeTasks, createTask, listTasks, runBot, updateTask, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { makePart, openWorld } from '../src/main/answer.js'
import { rebriefLine, teamRunner, type TurnKit } from '../src/main/team-runner.js'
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

it('does not queue or judge instructions from retired resend events', () => {
  const store = createBotThreads('one')
  store.handleEvent({ type: 'chat:steer-returned', channel: 'bot-one', texts: ['Do not submit'] })
  store.handleEvent({ type: 'chat:steer-unapplied', channel: 'bot-one', texts: ['Do not submit'] })
  expect(store.thread('one').waiting).toEqual([])
  expect(store.thread('one').unapplied).toEqual([])
})

it('never creates another task or consumes a question from repeated returned steering', async () => {
  const t = await setup(async () => ({ ...done('Which account?'), asked: true }))
  const store = createBotThreads('one')
  await t.chat('Find the report')
  const waiting = await t.settle('waiting')
  for (let i = 0; i < 2; i++) {
    store.handleEvent({ type: 'chat:steer-returned', channel: 'bot-one', texts: ['Find the report'] })
    store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Which account?' })
  }
  expect(store.thread('one').waiting).toEqual([])
  expect(t.sent).toHaveLength(1)
  expect(waiting.turns).toBe(1)
  expect(t.notified).toEqual(['waiting: Find the report'])
})

const BEFORE = '3층 회의실 이번 주 예약 현황 정리'
const AFTER = '3층 말고 5층 회의실 이번 주 예약 현황 정리'

async function steeredPart(shape: 'claude' | 'codex', kind: 'helper' | 'own', where: 'model' | 'tool') {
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
    const steer = await use('steer', { ask: AFTER, job: 'm1', replace: [{ brief: AFTER, make: true }] })
    release()
    await vi.waitFor(() => expect(reported).toEqual([task.id]))
    const [m, ...rest] = await members()
    return { steer, heard: heard.join('\n').split(AFTER).length - 1, line: heard.join('\n').includes(JSON.stringify(rebriefLine(AFTER))), calls: calls.length > 0, sessions: new Set(calls.map(one => `${one.session}#${one.pid}`)).size, closed, others: rest.length, part: { id: m!.id, state: m!.state, brief: m!.brief, said: m!.handBack?.items[0]?.text ?? m!.result } }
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

async function lateSteer(shape: 'claude' | 'codex', kind: 'helper' | 'own') {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const root = await mkdtemp(join(temporary, 'late-steer-'))
  const prompts: string[] = [], sessions = new Set<string>()
  let returned = (): void => {}, steered = (): void => {}
  const back = new Promise<void>(go => { returned = go }), applied = new Promise<void>(go => { steered = go })
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    sessions.add(job.sessionKey ?? '')
    prompts.push(job.prompt)
    const text = prompts.join('\n').includes(AFTER) ? '5층 회의실은 이번 주 화요일 오후만 비어 있어요.' : '3층 회의실은 이번 주 내내 차 있어요.'
    if (kind === 'helper') await job.tools.find(tool => tool.name === 'hand_back')!.run({ items: [{ text, sources: ['https://rooms.example/week'] }], status: 'done' })
    return { answer: text }
  }
  const engine = { id: shape, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools } as unknown as Engine
  let first = true
  const held = async <T>(work: Promise<T>): Promise<T> => { try { return await work } finally { if (first) { first = false; returned(); await applied } } }
  try {
    const world = await openWorld(root, engine), channel = botChannel(world.botId)
    const task = await createTask(world.paths, '회의실 예약 현황 알려줘', world.botId)
    await updateTask(world.paths, task.id, t => { t.state = 'running'; t.turns = 1 })
    const team = teamRunner({ paths: world.paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run: (deps, prompt, options) => held(runBot(deps, prompt, options)) })
    const reported: string[] = []
    team.reportTo((_channel, id) => { reported.push(id) })
    const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async () => [], make: job => held(makePart(world, job.what, job, [])) }
    const use = async (name: string, args: Record<string, unknown>) => JSON.parse(await team.tools(channel, kit, () => undefined).find(tool => tool.name === name)!.run(args, { task: '' })) as Record<string, unknown>
    const started = use(kind === 'own' ? 'build' : 'assign', kind === 'own' ? { what: BEFORE } : { ask: BEFORE, parts: [{ brief: BEFORE, make: true }] })
    await back
    const steer = await use('steer', { ask: AFTER, job: 'm1', replace: [{ brief: AFTER, make: true }] })
    steered()
    await started
    await vi.waitFor(() => expect(reported).toEqual([task.id]))
    const [m, ...rest] = (await listTasks(world.paths)).find(one => one.id === task.id)!.team!.members
    return { steer, told: prompts.slice(1), sessions: sessions.size, others: rest.length, part: { id: m!.id, state: m!.state, brief: m!.brief, said: m!.handBack?.items[0]?.text ?? m!.result } }
  } finally { await rm(root, { recursive: true, force: true }) }
}

for (const kind of ['helper', 'own'] as const) {
  it(`a ${kind} part steered after its model call returned and before it is marked done works the new brief in place and lands one result from it, on both engine shapes`, async () => {
    const claude = await lateSteer('claude', kind), codex = await lateSteer('codex', kind)
    expect(claude).toEqual({ steer: { started: [], changedInPlace: [expect.any(String)], runs: expect.any(String) }, told: [expect.stringContaining(AFTER)], sessions: 1, others: 0, part: { id: 'm1', state: 'done', brief: AFTER, said: '5층 회의실은 이번 주 화요일 오후만 비어 있어요.' } })
    expect(codex).toEqual(claude)
  })
}
