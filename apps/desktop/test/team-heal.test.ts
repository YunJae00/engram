import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { AuthError, QuotaError, RESULT_STEP_MS, TEAM_ANSWER_MS, briefKey, continuationPrompt, createBot, createTask, jobDueMs, listTasks, readBotTranscript, runBot, updateTask, type AgentTool, type DelegatedTask, type Engine, type VaultPaths } from 'core'
import { teamRunner, type TurnKit } from '../src/main/team-runner.js'
import { updateBot } from 'core/src/bots'
import { readCard } from '../../../packages/core/test/result-card.js'
import { fakeClock } from './helpers/fake-clock.js'
import { gateModelCalls } from '../src/main/model-call-gate.js'
import { withModelCallContext } from '../src/main/model-call-metrics.js'

beforeEach(() => { fakeClock() })

const START_MS = 15_000
const STALL_MS = 25_000
type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const hang = (signal: AbortSignal | undefined): Promise<never> => new Promise((_, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted'))))
const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, run: async () => 'results for "pier" at https://search.example/?q=pier:\n- timetable — https://pier.example/times — Saturday — 2026-12-12' }

async function desk(tag: string, run: Run, more: Partial<Parameters<typeof teamRunner>[0]> = {}, before: () => Promise<void> = async () => undefined, extraTools: AgentTool[] = []) {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(root, `engram-heal-${tag}-`)), '.engram') } as unknown as VaultPaths
  for (const name of ['엔그램', '다온', '서연']) await updateBot(paths, (await createBot(paths, { name })).id, name === '엔그램' ? {} : { label: '팀원' })
  const created = await createTask(paths, '목포 여객선 시간', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run, ...more })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => { await before(); return [...team.tools(lane, kit, () => undefined), search, ...extraTools] } }
  const reported: string[] = []
  team.reportTo(channel => { reported.push(channel) })
  const task = async () => (await listTasks(paths)).find(t => t.id === created.id)!
  const members = async () => (await task()).team?.members ?? []
  const assign = (parts: Record<string, unknown>[], then?: Record<string, unknown>) => team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '목포 여객선', parts, ...(then ? { then } : {}) }, { task: '' })
  const settled = async () => { await vi.waitFor(() => expect(reported).toEqual(['bot-b1'])); return members() }
  return { team, task, members, assign, settled, reported, paths }
}

const hand = (tools: readonly AgentTool[], text: string, page = 'https://pier.example/times') => tools.find(t => t.name === 'hand_back')!.run({ items: [{ text, sources: [page] }], status: 'done' }, { task: '' })
const card = (task: DelegatedTask) => readCard(continuationPrompt(task, 'report'))

it('a teammate who answers a simple arithmetic brief directly finishes once without a retry or helper', async () => {
  let runs = 0
  const w = await desk('direct', async (deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    expect(await deps.tools.find(tool => tool.name === 'work_calculate')!.run({ calculations: [] }, { task: '' })).toBe('86400')
    return { answer: '윤년의 하루는 86,400초예요.', steps: [], fellBack: false }
  }, {}, async () => undefined, [{ name: 'work_calculate', acts: false, description: '', argsSchema: {}, run: async () => '86400' }])
  await w.assign([{ who: '다온', brief: '윤년의 하루가 몇 초인지 계산해 줘', lookup: false }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(one).toMatchObject({ state: 'done', attempts: 1, result: '윤년의 하루는 86,400초예요.' })
  expect(one).not.toHaveProperty('givenOver')
  expect(card(await w.task()).parts).toMatchObject([{ state: 'done' }])
})

it('a direct claim after a refused hand-back cannot bypass the sourced hand-back contract', async () => {
  let runs = 0
  const w = await desk('unsourced', async (deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    await deps.tools.find(tool => tool.name === 'hand_back')!.run({ items: [{ text: '목포 첫 배는 아침 6시예요.', sources: [] }], status: 'done' }, { task: '' })
    return { answer: '목포 첫 배는 아침 6시예요.', steps: [], fellBack: false }
  }, { answerMs: 9_000 })
  await w.assign([{ who: '다온', brief: '목포 첫 배 시간을 조사해 줘' }])
  const [one] = await w.settled()
  expect(runs).toBeGreaterThan(1)
  expect(one).toMatchObject({ unfinished: true, ended: 'no-result' })
  expect(one?.result).toBeUndefined()
})

it.each(['file_read', 'file_read_package', 'file_read_workbook', 'find_files'])('a source-free calculation cannot use %s to bypass the sourced hand-back contract', async name => {
  const w = await desk(`read-${name}`, async (deps, _prompt, options = {}) => {
    options.onStart?.()
    expect(deps.tools.find(tool => tool.name === name)).toBeUndefined()
    return { answer: '', steps: [], fellBack: false }
  }, { answerMs: 9_000 }, async () => undefined, [{ name, acts: false, description: '', argsSchema: {}, run: async () => '동백 축제 개장: 오전 10시' }])
  await w.assign([{ brief: '동백 축제 안내문을 읽고 개장 시간을 알려줘', lookup: false }])
  const [one] = await w.settled()
  expect(one).toMatchObject({ unfinished: true, ended: 'no-result' })
  expect(one?.result).toBeUndefined()
})

it.each(['read_desktop', 'look_desktop', 'app_read', 'app_text', 'read_live_document', 'outlook_read', 'desk_activity', 'notifications', 'future_read'])('a source-free calculation cannot use %s to bypass the sourced hand-back contract', async name => {
  const w = await desk(`observe-${name}`, async (deps, _prompt, options = {}) => {
    options.onStart?.()
    expect(deps.tools.find(tool => tool.name === name)).toBeUndefined()
    return { answer: '', steps: [], fellBack: false }
  }, { answerMs: 9_000 }, async () => undefined, [{ name, acts: false, description: '', argsSchema: {}, run: async () => '동백 축제 개장: 오전 10시' }])
  await w.assign([{ brief: '동백 축제 안내문을 읽고 개장 시간을 알려줘', lookup: false }])
  const [one] = await w.settled()
  expect(one).toMatchObject({ unfinished: true, ended: 'no-result' })
  expect(one?.result).toBeUndefined()
})

it('a started part that never emits is aborted at the silence window and tried again', async () => {
  const at: number[] = []
  let firstAborts = 0
  const w = await desk('start', async (deps, _prompt, options = {}) => {
    at.push(Date.now())
    options.onStart?.()
    if (at.length === 1) { options.signal?.addEventListener('abort', () => { firstAborts++ }); return hang(options.signal) }
    options.onStart?.()
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(at[1]! - at[0]!).toBe(STALL_MS)
  expect(at).toHaveLength(2)
  expect(firstAborts).toBe(1)
  expect(one).toMatchObject({ state: 'done', attempts: 2, result: '목포 첫 배는 06:40이에요.' })
})

it.each(['startup', 'first token'] as const)('keeps a healthy %s within its watch window without aborting', async phase => {
  let runs = 0, aborts = 0, abortedBeforeResult = false
  const w = await desk(`slow-${phase}`, async (deps, _prompt, options = {}) => {
    runs++
    options.signal?.addEventListener('abort', () => { aborts++ })
    if (phase === 'startup') await new Promise(resolve => setTimeout(resolve, 10_000))
    options.onStart?.()
    if (phase === 'first token') await new Promise(resolve => setTimeout(resolve, 20_000))
    options.onProgress?.()
    abortedBeforeResult = options.signal?.aborted ?? false
    await hand(deps.tools, '통영항 야간 배는 20:20이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '통영항 야간 배 시간을 확인해 줘' }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(abortedBeforeResult).toBe(false)
  expect(aborts).toBe(1)
  expect(one).toMatchObject({ attempts: 1, result: '통영항 야간 배는 20:20이에요.' })
})

it('a model call made for a part counts as the person\'s work, so it starts at once right after the lead\'s own call instead of waiting out the quiet time kept for background chores', async () => {
  const engine = gateModelCalls({ id: 'heal-gate', run: async function* () {}, runTools: async () => ({ answer: '' }) } as unknown as Engine)
  const job = { prompt: '', system: '', tools: [], workdir: '' } as unknown as Parameters<NonNullable<Engine['runTools']>>[0]
  await withModelCallContext({ channel: 'bot-b1', task: 'lead', purpose: 'task' }, () => engine.runTools!(job))
  let waited = -1
  const w = await desk('gate', async (deps, _prompt, options = {}) => {
    const from = Date.now()
    await engine.runTools!({ ...job, signal: options.signal })
    waited = Date.now() - from
    options.onStart?.()
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(waited).toBe(0)
  expect(one).toMatchObject({ state: 'done', attempts: 1, result: '목포 첫 배는 06:40이에요.' })
})

it('a dispatched engine with no start event is aborted once at 15 seconds and retried', async () => {
  const at: number[] = []
  let aborts = 0
  const w = await desk('unstarted', async (deps, _prompt, options = {}) => {
    at.push(Date.now())
    if (at.length === 1) {
      options.signal?.addEventListener('abort', () => { aborts++ })
      return hang(options.signal)
    }
    options.onStart?.()
    await hand(deps.tools, '속초항 안내는 오전 8시에 시작해요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '속초항 안내 시작 시간' }])
  const [one] = await w.settled()
  expect(at[1]! - at[0]!).toBe(START_MS)
  expect(aborts).toBe(1)
  expect(one).toMatchObject({ attempts: 2, misses: ['never-started'], state: 'done' })
})

it('a part stuck before its first model call is caught by the same start window and tried again', async () => {
  let setups = 0, runs = 0
  const w = await desk('setup', async (deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    return { answer: '', steps: [], fellBack: false }
  }, {}, () => ++setups === 1 ? new Promise<void>(() => undefined) : Promise.resolve())
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(setups).toBe(2)
  expect(runs).toBe(1)
  expect(one).toMatchObject({ state: 'done', attempts: 2, result: '목포 첫 배는 06:40이에요.' })
})

it('a part that hands back nothing and then stops is tried again like any empty ending', async () => {
  let runs = 0
  const w = await desk('nothing', async (deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    if (!options.session?.includes('~')) { await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [], status: 'nothing' }, { task: '' }); return { answer: '', steps: [], fellBack: false } }
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ brief: '목포 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(runs).toBeGreaterThan(1)
  expect(one).toMatchObject({ state: 'done', attempts: 2, result: '목포 첫 배는 06:40이에요.' })
})

it('a part left with less than a search round before its own deadline is not retried or handed on, and ends with its reason', async () => {
  let runs = 0
  const helper = await desk('late-helper', async (_deps, _prompt, options = {}) => { runs++; options.onStart?.(); return hang(options.signal) })
  await helper.assign([{ brief: '목포 여객선 첫 배' }])
  const [alone] = await helper.settled()
  expect(runs).toBe(1)
  expect(alone).toMatchObject({ ended: 'timed-out', attempts: 1 })
})

it('a named part that never starts twice still reaches a helper, which keeps the named part\'s own time to land late in the same thread', async () => {
  const at: number[] = []
  let landed: number | undefined
  const w = await desk('late-named', async (deps, _prompt, options = {}) => {
    at.push(Date.now())
    options.onStart?.()
    if (at.length < 3) return hang(options.signal)
    options.onStart?.()
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    landed = Date.now()
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }])
  await vi.waitFor(() => expect(landed).toBeDefined())
  expect(at).toHaveLength(3)
  expect(at[2]! - at[0]!).toBe(2 * STALL_MS)
  expect((await w.members())[0]).toMatchObject({ attempts: 3, givenOver: '다온', result: '목포 첫 배는 06:40이에요.' })
  expect(card(await w.task()).parts[0]).toMatchObject({ retried: true, meantFor: '다온' })
})

it('a retried part that is not a lookup is still cut at the job deadline', async () => {
  let runs = 0, cutAt = 0
  const w = await desk('ceiling', async (_deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    if (runs === 1) throw new Error('page would not load')
    while (!options.signal?.aborted) { options.onProgress?.(); await new Promise(resolve => setTimeout(resolve, 10_000)) }
    cutAt = Date.now()
    return { answer: '', steps: [], fellBack: false }
  })
  const from = Date.now()
  await w.assign([{ brief: '목포 여객선 안내문', make: true }])
  const [one] = await w.settled()
  expect(runs).toBe(2)
  expect(one).toMatchObject({ ended: 'timed-out', attempts: 2 })
  expect(cutAt - from).toBeLessThanOrEqual(35_000)
})

it('the first source-free attempt is cut at its deadline even while it keeps producing steps', async () => {
  let runs = 0, stoppedAt = 0
  const w = await desk('first-ceiling', async (_deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    const pulse = setInterval(() => options.onProgress?.(), 1_000)
    try { return await hang(options.signal) } finally { clearInterval(pulse); stoppedAt = Date.now() }
  }, { answerMs: 10_000 })
  await w.assign([{ brief: '동백 축제 안내 한 줄을 써 줘', lookup: false }])
  const task = await w.task()
  const deadline = Date.parse(task.createdAt) + (jobDueMs(task.team!.members) - RESULT_STEP_MS) * 10_000 / TEAM_ANSWER_MS
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(one).toMatchObject({ attempts: 1, ended: 'timed-out' })
  expect(stoppedAt).toBeLessThanOrEqual(deadline + 1)
})

it('a part that goes silent mid-step is aborted at the stall window and tried again', async () => {
  const at: number[] = []
  const w = await desk('stall', async (deps, _prompt, options = {}) => {
    at.push(Date.now())
    options.onStart?.()
    options.onProgress?.()
    if (at.length === 1) return hang(options.signal)
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(at[1]! - at[0]!).toBe(STALL_MS)
  expect(one).toMatchObject({ attempts: 2, result: '목포 첫 배는 06:40이에요.' })
})

it('a part whose model streams beyond the idle window finishes once without a tool step between tokens', async () => {
  let runs = 0
  const engine = {
    id: 'mock', detect: async () => ({ installed: true, loggedIn: true }),
    async *run() {
      runs++
      for (let i = 0; i < 36; i++) {
        await new Promise(resolve => setTimeout(resolve, 1_000))
        yield { type: 'token' as const, text: ' ' }
      }
      yield { type: 'result' as const, text: JSON.stringify({ tool: 'hand_back', args: { items: [{ text: '춘천 도서관은 오전 9시에 열어요.', sources: ['https://library.example/opening'] }], status: 'done' } }) }
    },
  } as unknown as Engine
  const workdir = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const w = await desk('streaming', (deps, prompt, options = {}) => runBot({ ...deps, engine, workdir: workdir as typeof deps.workdir }, prompt, { ...options, guided: true }), { answerMs: 50_000 })
  await w.assign([{ who: '다온', brief: '춘천 도서관 개관 시간을 찾아줘' }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(one).toMatchObject({ attempts: 1, result: '춘천 도서관은 오전 9시에 열어요.' })
})

it.each(['auth', 'quota'] as const)('a returned %s end after a tool step closes without retry', async kind => {
  let runs = 0
  const blocked: unknown[] = []
  const w = await desk(`returned-${kind}`, async (_deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    options.onProgress?.()
    return { answer: '', steps: [{ tool: 'search_web', args: {}, observation: 'A page was read.' }], fellBack: false, endReason: kind, incomplete: 'unfinished' }
  }, { blocked: (_channel, error) => blocked.push(error) })
  await w.assign([{ who: '다온', brief: '춘천 도서관 개관 시간을 찾아줘' }])
  await vi.waitFor(async () => expect((await w.task()).state).toBe('failed'))
  expect(runs).toBe(1)
  expect(blocked).toHaveLength(1)
  expect(blocked[0]).toMatchObject({ kind })
  expect((await w.members()).every(m => m.state === 'done' && m.ended === 'error' && !m.givenOver)).toBe(true)
})

it('a throwing part is tried again, and the second hand-back is what the job delivers', async () => {
  let runs = 0
  const w = await desk('throw', async (deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    if (runs === 1) throw new Error('page would not load')
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ brief: '목포 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(runs).toBe(2)
  expect(one).toMatchObject({ state: 'done', attempts: 2, result: '목포 첫 배는 06:40이에요.' })
  expect(one!.ended).toBeUndefined()
})

it('a second failure of a named teammate starts a helper with the same brief, and the card says who it was for', async () => {
  const briefs: string[] = [], roles: string[] = []
  const w = await desk('reassign', async (deps, prompt, options = {}) => {
    options.onStart?.()
    roles.push(options.persona?.who ?? '')
    briefs.push(prompt)
    if (roles.length < 3) throw new Error('page would not load')
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(roles.map(who => /You are ([^,]+)/.exec(who)?.[1])).toEqual(['다온', '다온', 'helper'])
  expect(briefs.every(brief => brief.includes('목포 여객선 첫 배'))).toBe(true)
  expect(one).toMatchObject({ role: 'helper', givenOver: '다온', attempts: 3, result: '목포 첫 배는 06:40이에요.' })
  expect(card(await w.task()).parts[0]).toMatchObject({ retried: true, meantFor: '다온', state: 'done' })
})

it.each(['named', 'helper', 'chain'] as const)('records the receiving brief for a %s handoff and keeps the source facts in the working brief', async mode => {
  let runs = 0
  const first = '광양항 야간 운항을 확인해 줘'
  const nextBrief = '그 시간으로 짧은 안내문을 써 줘'
  const w = await desk(`room-handoff-${mode}`, async (deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    if (mode === 'helper' && runs < 3) throw new Error('page would not load')
    await hand(deps.tools, '광양항 마지막 배는 21:10이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  if (mode === 'chain') await w.assign([{ who: '다온', brief: first }], { who: '서연', brief: nextBrief })
  else await w.assign([{ who: '다온', brief: first }], { who: '서연', brief: nextBrief, after: '다온' })
  const members = await w.settled()
  const next = members.find(one => one.role === '서연')!
  const task = await w.task()
  const room = (await readBotTranscript(w.paths, next.botId!)).find(turn => turn.key === briefKey(task.id, next.id))
  expect(room?.text).toBe(nextBrief)
  expect(room?.by).toBeDefined()
  expect(next.brief).toContain(first)
  expect(next.brief).toContain('광양항 마지막 배는 21:10이에요.')
  if (mode === 'helper') expect(members[0]?.givenOver).toBe('다온')
})

it('a third failure ends the part with the reason and does not start another', async () => {
  let runs = 0
  const w = await desk('third', async (_deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    throw new Error('page would not load')
  })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(runs).toBe(3)
  expect(one).toMatchObject({ state: 'done', unfinished: true, ended: 'error', attempts: 3, givenOver: '다온' })
  expect(card(await w.task()).parts[0]).toMatchObject({ state: 'ended:error', retried: true, meantFor: '다온' })
})

it.each([['auth', () => new AuthError('not logged in')], ['quota', () => new QuotaError('usage limit reached')]] as const)('a %s error with nothing else in the job able to answer fails at once with no retry and closes the job with the fixed line', async (kind, fail) => {
  let runs = 0
  const blocked: unknown[] = []
  const w = await desk(kind, async (_deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    throw fail()
  }, { blocked: (_channel, error) => { blocked.push(error) } })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }])
  await vi.waitFor(async () => expect((await w.task()).state).toBe('failed'))
  expect(runs).toBe(1)
  expect(blocked).toHaveLength(1)
  expect(blocked[0]).toMatchObject({ kind })
  expect((await w.members()).every(m => m.state === 'done' && m.ended === 'error' && !m.givenOver)).toBe(true)
  await new Promise(resolve => setTimeout(resolve, START_MS))
  expect(runs).toBe(1)
  expect(w.reported).toEqual([])
})

it('a usage limit ends its part while another part finishes', async () => {
  const blocked: unknown[] = []
  let limited = 0
  const w = await desk('limit-sibling', async (deps, prompt, options = {}) => {
    options.onStart?.()
    if (prompt.includes('마지막 배')) { limited++; throw new QuotaError('usage limit reached') }
    await new Promise(resolve => setTimeout(resolve, 2_000))
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    return { answer: '', steps: [], fellBack: false }
  }, { blocked: (_channel, error) => { blocked.push(error) } })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }, { who: '서연', brief: '목포 여객선 마지막 배' }])
  await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['done', 'done']))
  const parts = await w.members()
  expect(limited).toBe(1)
  expect(blocked).toHaveLength(0)
  expect(parts.find(m => m.role === '서연')).toMatchObject({ ended: 'error', attempts: 1 })
  expect(parts.find(m => m.role === '다온')).toMatchObject({ state: 'done' })
  expect(w.reported).toEqual(['bot-b1'])
})

it('halt during a retry stops it and nothing runs afterwards', async () => {
  let runs = 0, retrying!: () => void
  const second = new Promise<void>(resolve => { retrying = resolve })
  const w = await desk('halt', async (_deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    if (runs === 1) throw new Error('page would not load')
    retrying()
    return hang(options.signal)
  })
  void w.assign([{ brief: '목포 여객선 첫 배' }]).catch(() => undefined)
  await second
  const at = Date.now()
  await w.team.stop('bot-b1')
  await vi.waitFor(async () => expect((await w.members())[0]?.state).toBe('released'))
  expect(Date.now() - at).toBeLessThan(3_000)
  expect(runs).toBe(2)
  await new Promise(resolve => setTimeout(resolve, START_MS))
  expect(runs).toBe(2)
})

it('a healthy part is not aborted, and waiting on the person is not a stall', async () => {
  let person = false, runs = 0
  const w = await desk('healthy', async (deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    options.onProgress?.()
    person = true
    await new Promise(resolve => setTimeout(resolve, STALL_MS + 2_000))
    options.onProgress?.()
    person = false
    await hand(deps.tools, '목포 첫 배는 06:40이에요.')
    return { answer: '', steps: [], fellBack: false }
  }, { waitingForPerson: () => person })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(one).toMatchObject({ attempts: 1, state: 'done', result: '목포 첫 배는 06:40이에요.' })
  expect(one).not.toHaveProperty('givenOver')
})

it('a then chain whose first part fails says the next part did not start', async () => {
  const w = await desk('then', async (_deps, prompt, options = {}) => {
    options.onStart?.()
    if (prompt.includes('목포 여객선 첫 배') || prompt.includes('안내 한 줄')) throw new Error('page would not load')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '목포 여객선 첫 배' }], { who: '서연', brief: '안내 한 줄', after: '다온' })
  await w.settled()
  const parts = card(await w.task()).parts
  expect(parts).toHaveLength(1)
  expect(parts[0]).toMatchObject({ state: 'ended:error', notStarted: '서연' })
  expect(continuationPrompt(await w.task(), 'report')).toContain('서연 [not started because the part before it ended without a result: it hit an error]')
})

it('a hand-off after a part that only ever found nothing never starts, and the closing facts say why', async () => {
  const briefs: string[] = []
  const w = await desk('then-nothing', async (deps, prompt, options = {}) => {
    briefs.push(prompt)
    options.onStart?.()
    await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [], status: 'nothing' }, { task: '' })
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '진도 쏠비치 겨울 휴관일' }], { who: '서연', brief: '휴관 안내 문자', after: '다온' })
  await w.settled()
  expect(briefs.some(one => one.includes('휴관 안내 문자') && !one.includes('진도 쏠비치'))).toBe(false)
  expect((await w.members()).filter(m => m.role === '서연')).toEqual([])
  expect(card(await w.task()).parts[0]).toMatchObject({ state: 'nothing', notStarted: '서연' })
  expect(continuationPrompt(await w.task(), 'report')).toContain('서연 [not started because the part before it ended without a result: it found nothing]')
})

it('a teammate on the step-by-step engine path retries after silence following start', async () => {
  const workdir = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  let calls = 0
  const slow = {
    id: 'mock', detect: async () => ({ installed: true, loggedIn: true }),
    async *run(job: { signal?: AbortSignal; onStart?: () => void }) {
      calls++
      job.onStart?.()
      if (calls === 1) await Promise.race([new Promise(resolve => setTimeout(resolve, STALL_MS + 5_000)), hang(job.signal)])
      yield { type: 'result' as const, text: JSON.stringify({ tool: 'hand_back', args: { items: [{ text: '완도 첫 배는 07:00이에요.', sources: ['https://pier.example/wando'] }], status: 'done' } }) }
    },
  } as unknown as Engine
  const w = await desk('guided', (deps, prompt, options = {}) => runBot({ ...deps, engine: slow, workdir: workdir as typeof deps.workdir }, prompt, { ...options, guided: true }))
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(calls).toBe(2)
  expect(one).toMatchObject({ attempts: 2, misses: ['stalled'], state: 'done', result: '완도 첫 배는 07:00이에요.' })
})

it('a part forced to fail once still delivers, in wording no harness case uses', async () => {
  const said = '울릉도 도동항 첫 배는 토요일 오전 6시 10분에 떠요.'
  let runs = 0
  const w = await desk('wording', async (deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    if (runs === 1) throw new Error('the harbour page did not answer')
    await hand(deps.tools, said, 'https://ferry.ulleung.example/dodong')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ brief: '울릉도 도동항 첫 배' }])
  const [one] = await w.settled()
  expect(runs).toBe(2)
  expect(one).toMatchObject({ state: 'done', attempts: 2, result: said })
  expect(card(await w.task()).parts[0]).toMatchObject({ state: 'done', retried: true, result: said })
})

it('a run that ignores the abort and never settles is left behind at the silence window, and tried again', async () => {
  let runs = 0
  const w = await desk('deaf', async (deps, _prompt, options = {}) => {
    runs++
    options.onStart?.()
    if (runs === 1) return new Promise<never>(() => undefined)
    options.onStart?.()
    await hand(deps.tools, '군산 첫 배는 07:10이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '군산 여객선 첫 배' }])
  const [one] = await w.settled()
  expect(runs).toBe(2)
  expect(one).toMatchObject({ state: 'done', attempts: 2, misses: ['stalled'], result: '군산 첫 배는 07:10이에요.' })
})

it('a try again gets only the tokens its part has left, never the first share once more', async () => {
  const budgets: number[] = []
  const w = await desk('budget', async (deps, _prompt, options = {}) => {
    budgets.push(options.tokenBudget!)
    options.onStart?.()
    if (budgets.length === 1) { options.onUsage?.(4_321); return { answer: '', steps: [], fellBack: false } }
    await hand(deps.tools, '군산 첫 배는 07:10이에요.')
    return { answer: '', steps: [], fellBack: false }
  })
  await w.assign([{ who: '다온', brief: '군산 여객선 첫 배' }])
  await w.settled()
  expect(budgets).toHaveLength(2)
  expect(budgets[1]).toBe(budgets[0]! - 4_321)
})
