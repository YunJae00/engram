import { expect, it } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { LINES, READ_BYTES, runToolSession, SESSION_MAX_CALLS } from '../src/agent-session.js'
import { READS_AT_ONCE } from '../src/read-gate.js'
import { HAND_BACK_MS, LOOKUP_MAX_CALLS, TEAM_ANSWER_MS } from '../src/team-hire-tools.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'

const workdir = 'C:/tmp' as EngineCwd
const eachCallItsOwnResponse = (job: ToolSessionJob): ToolSessionJob => ({ ...job, tools: job.tools.map(tool => ({ ...tool, run: args => { job.onResponseStart?.(); return tool.run(args) } })) })
function engine(run: (job: ToolSessionJob) => Promise<void>, desktop = true, answer = 'Observed'): Engine {
  return { desktopToolIsolation: desktop, runTools: async (job: ToolSessionJob) => { await run(eachCallItsOwnResponse(job)); return { answer } } } as Engine
}
function read(run: AgentTool['run'], desktop = true): AgentTool {
  return { name: desktop ? 'read_desktop' : 'search_memory', effect: 'read' as const, description: 'Read', argsSchema: {}, run }
}

it('orders overlapping desktop callbacks without overlapping observations', async () => {
  let active = 0, peak = 0
  const order: number[] = []
  const result = await runToolSession({ workdir, engine: engine(async (job) => {
    await Promise.all(Array.from({ length: 4 }, (_, index) => job.tools[0]!.run({ index })))
  }), tools: [read(async (args) => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    order.push(Number(args['index']))
    active--
    return 'Fresh observation'
  })] }, 'Inspect the selected workspace')
  expect(peak).toBe(1)
  expect(order).toEqual([0, 1, 2, 3])
  expect(result.steps).toHaveLength(4)
})

it.each([true, false])('counts in-flight calls against the hard allowance (desktop=%s)', async (desktop) => {
  let dispatched = 0
  const result = await runToolSession({ workdir, engine: engine(async (job) => {
    await Promise.all(Array.from({ length: 150 }, () => job.tools[0]!.run({})))
  }, desktop), tools: [read(async () => { dispatched++; await Promise.resolve(); return 'Fresh observation' }, desktop)] }, 'Inspect the workspace')
  expect(dispatched).toBe(SESSION_MAX_CALLS)
  expect(result.steps).toHaveLength(SESSION_MAX_CALLS)
  expect(result.stopped).toBe('calls')
})

it('checks a queued phase checkpoint only after the cited observation completes', async () => {
  const result = await runToolSession({ workdir, engine: engine(async (job) => {
    const plan = job.tools.find((tool) => tool.name === 'task_plan')!
    await plan.run({ phases: ['Inspect', 'Verify'] })
    const observation = job.tools[0]!.run({})
    const checkpoint = plan.run({ evidenceStep: 2, finding: 'The workspace is visible' })
    await observation
    expect(await checkpoint).toContain('"completed":1')
  }), tools: [read(async () => { await Promise.resolve(); return 'Fresh observation' })] }, 'Inspect and verify the workspace')
  expect(result.steps.map((step) => step.tool)).toEqual(['task_plan', 'read_desktop', 'task_plan'])
  expect(result.incomplete).toBeUndefined()
})

it('does not dispatch a queued desktop call after cancellation', async () => {
  const controller = new AbortController()
  let dispatched = 0
  await expect(runToolSession({ workdir, engine: engine(async (job) => {
    const results = await Promise.allSettled([job.tools[0]!.run({}), job.tools[0]!.run({})])
    expect(results[1]!.status).toBe('rejected')
  }), tools: [read(async () => { dispatched++; await Promise.resolve(); controller.abort(); return 'Fresh observation' })] }, 'Inspect', { signal: controller.signal })).rejects.toThrow()
  expect(dispatched).toBe(1)
})

it('does not dispatch callbacks after the engine has ended its session', async () => {
  let lateCall: (() => ReturnType<ToolSessionJob['tools'][number]['run']>) | undefined
  let dispatched = 0
  await runToolSession({ workdir, engine: engine(async (job) => { lateCall = () => job.tools[0]!.run({}) }), tools: [read(async () => { dispatched++; return 'Fresh observation' })] }, 'Inspect')
  await expect(lateCall!()).rejects.toThrow(/session.*ended/)
  expect(dispatched).toBe(0)
})

it('aborts unfinished tools and drops queued input when the engine returns early', async () => {
  let dispatched = 0
  let outcomes: Promise<PromiseSettledResult<unknown>[]> | undefined
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const result = await runToolSession({ workdir, engine: engine(async (job) => {
    outcomes = Promise.allSettled([job.tools[0]!.run({}), job.tools[0]!.run({})])
    await started
  }), tools: [read(async (_args, context) => {
    dispatched++
    entered()
    await new Promise<void>((resolve) => context.signal!.addEventListener('abort', () => resolve(), { once: true }))
    return 'A late result is not proof'
  })] }, 'Inspect')
  expect(result.incomplete).toContain('before all requested tool results')
  expect((await outcomes!).every((outcome) => outcome.status === 'rejected')).toBe(true)
  expect(dispatched).toBe(1)
  expect(result.steps).toHaveLength(0)
})

it('runs calls of a tool marked for reading side by side in a plain session, and calls of any other tool one at a time', async () => {
  const most = async (parallel: boolean): Promise<number> => {
    let active = 0, peak = 0
    await runToolSession({ workdir, engine: engine(async (job) => {
      await Promise.all([job.tools[0]!.run({}), job.tools[0]!.run({})])
    }, false), tools: [{ ...read(async () => { peak = Math.max(peak, ++active); await Promise.resolve(); active--; return 'Found' }, false), ...(parallel ? { parallel: true as const } : {}) }] }, 'Search')
    return peak
  }
  expect(await most(true)).toBe(2)
  expect(await most(false)).toBe(1)
})

it('keeps dispatched but unverified input incomplete and does not replay it', async () => {
  let dispatched = 0
  const result = await runToolSession({ workdir, engine: engine(async (job) => { await job.tools[0]!.run({}) }), tools: [{
    name: 'desktop_action', effect: 'act', description: 'Act', argsSchema: {}, run: async () => {
      dispatched++
      return '{"dispatched":true,"error":"Readback failed","observationMayBeStale":true,"requiresVerification":true}'
    },
  }] }, 'Change the selected field')
  expect(result.incomplete).toContain('not been verified')
  expect(dispatched).toBe(1)
})

it('keeps concurrent callbacks within the total ceiling after verified phase allowances', async () => {
  const result = await runToolSession({ workdir, engine: engine(async (job) => {
    const plan = job.tools.find((tool) => tool.name === 'task_plan')!
    await plan.run({ phases: ['Prepare', 'Edit', 'Review', 'Validate', 'Finish'] })
    for (let phase = 0; phase < 4; phase++) {
      await job.tools[0]!.run({})
      await plan.run({ evidenceStep: 2 + phase * 2, finding: 'The phase result is visible' })
    }
    await Promise.all(Array.from({ length: 150 }, () => job.tools[0]!.run({})))
  }), tools: [read(async () => { await Promise.resolve(); return 'Fresh observation' })] }, 'Perform the requested changes')
  expect(result.steps).toHaveLength(120)
  expect(result.stopped).toBe('calls')
  expect(result.incomplete).toBeUndefined()
})

it.each(['unverified', 'exhausted'] as const)('keeps the model\'s completion claim as its words and marks the result unfinished when %s', async (state) => {
  const result = await runToolSession({ workdir, engine: engine(async (job) => {
    for (let call = 0; call < (state === 'exhausted' ? SESSION_MAX_CALLS + 1 : 1); call++) await job.tools[0]!.run({})
  }, true, 'Everything completed'), tools: [{ name: 'desktop_action', effect: 'act', description: 'Act', argsSchema: {}, run: async () => state === 'unverified'
    ? '{"dispatched":true,"error":"Readback failed","observationMayBeStale":true}'
    : '{"observation":{"snapshot":"fresh"}}',
  }] }, 'Change the field')
  expect(result.answer).toBe('Everything completed')
  expect(result.incomplete ?? result.stopped).toBeTruthy()
})

it('does not admit a plan revision at the exhausted phase boundary', async () => {
  let revision = ''
  const result = await runToolSession({ workdir, engine: engine(async (job) => {
    const plan = job.tools.find((tool) => tool.name === 'task_plan')!
    await plan.run({ phases: ['Prepare', 'Verify'] })
    for (let call = 0; call < SESSION_MAX_CALLS - 1; call++) await job.tools[0]!.run({})
    revision = String(await plan.run({ remainingPhases: ['Revised work', 'Verify'], evidenceStep: SESSION_MAX_CALLS, finding: 'The layout changed' }))
  }), tools: [read(async () => 'Fresh observation')] }, 'Change the field')
  expect(revision).toContain('No more calls')
  expect(result.steps).toHaveLength(SESSION_MAX_CALLS)
  expect(result.incomplete).toBeUndefined()
})

function webTool(name: string, effect: 'read' | 'act', parallel: boolean, run: AgentTool['run']): AgentTool {
  return { name, effect, description: name, argsSchema: {}, ...(parallel ? { parallel: true as const } : {}), run }
}

it('runs three web reads at once in a browser session, a fourth after one ends, and gives each call its own page', async () => {
  const open = new Set<string>(), seen: number[] = []
  const gates = new Map<string, () => void>()
  const reading = (key: string): AgentTool['run'] => async (args) => {
    open.add(key); seen.push(open.size)
    await new Promise<void>(go => gates.set(key, go))
    open.delete(key)
    return `page for ${String(args['url'] ?? args['query'] ?? (args['pages'] as { url: string }[])[0]!.url)}`
  }
  let answers: string[] = []
  await runToolSession({ workdir, engine: engine(async (job) => {
    const named = (name: string) => job.tools.find(tool => tool.name === name)!
    const runs = [named('open_page').run({ url: 'https://ferry.example/timetable' }), named('search_web').run({ query: '여객선 결항 공지' }), named('read_pages').run({ pages: [{ url: 'https://port.example/notice', ready: '운항' }] })]
    const fourth = named('look_more').run({ url: 'https://harbor.example/weather' })
    while (gates.size < 3) await new Promise(resolve => setTimeout(resolve, 0))
    expect(gates.has('look_more')).toBe(false)
    for (const key of ['read_pages', 'search_web', 'open_page']) { gates.get(key)!(); await new Promise(resolve => setTimeout(resolve, 0)) }
    while (!gates.has('look_more')) await new Promise(resolve => setTimeout(resolve, 0))
    gates.get('look_more')!()
    answers = (await Promise.all([...runs, fourth])).map(out => typeof out === 'string' ? out : out.text)
  }, false), tools: [webTool('open_page', 'read', true, reading('open_page')), webTool('search_web', 'read', true, reading('search_web')), webTool('read_pages', 'read', true, reading('read_pages')), webTool('look_more', 'read', true, reading('look_more'))] }, '여객선 시간표랑 결항 공지 같이 봐줘')
  expect(Math.max(...seen)).toBe(3)
  expect(answers[3]).toContain('page for https://harbor.example/weather')
  expect(answers[0]).toContain('page for https://ferry.example/timetable')
  expect(answers[1]).toContain('page for 여객선 결항 공지')
  expect(answers[2]).toContain('page for https://port.example/notice')
})

it('holds an acting page tool until the reads before it end, and reads after it wait for it', async () => {
  const log: string[] = []
  const gates = new Map<string, () => void>()
  const step = (key: string): AgentTool['run'] => async () => {
    log.push(`start ${key}`)
    await new Promise<void>(go => gates.set(key, go))
    log.push(`end ${key}`)
    return key
  }
  const tick = () => new Promise(resolve => setTimeout(resolve, 0))
  await runToolSession({ workdir, engine: engine(async (job) => {
    const named = (name: string) => job.tools.find(tool => tool.name === name)!
    const runs = [named('open_page').run({ url: 'https://library.example/a' }), named('search_web').run({ query: '도서관 휴관일' }), named('press').run({ target: '대출 연장' }), named('read_pages').run({ pages: [{ url: 'https://library.example/b', ready: '휴관' }] })]
    for (let i = 0; i < 5; i++) await tick()
    expect(log).toEqual(['start open_page', 'start search_web'])
    gates.get('open_page')!(); await tick()
    expect(log).not.toContain('start press')
    gates.get('search_web')!(); for (let i = 0; i < 3; i++) await tick()
    expect(log.slice(-1)).toEqual(['start press'])
    expect(log).not.toContain('start read_pages')
    gates.get('press')!(); for (let i = 0; i < 3; i++) await tick()
    expect(log.slice(-1)).toEqual(['start read_pages'])
    gates.get('read_pages')!()
    await Promise.all(runs)
  }, false), tools: [webTool('open_page', 'read', true, step('open_page')), webTool('search_web', 'read', true, step('search_web')), webTool('press', 'act', false, step('press')), webTool('read_pages', 'read', true, step('read_pages'))] }, '도서관 대출 연장해줘')
})

const MEASURED = {
  search_web: { reads: 56, p50Ms: 2_467, p90Ms: 3_578, maxMs: 8_407, maxChars: 4_707 },
  open_page: { reads: 28, p50Ms: 1_626, p90Ms: 3_104, maxMs: 3_648, p50Chars: 9_320 },
  teammateFirstCallBytes: 14_462,
}

it('derives the read caps from measured page costs: a read at the slowest p90 fits before the hand-back, three reads fit a teammate line, and two rounds of three plus the hand-back fit its time', () => {
  const slowest = Math.max(MEASURED.search_web.p90Ms, MEASURED.open_page.p90Ms)
  expect(TEAM_ANSWER_MS - HAND_BACK_MS).toBeGreaterThanOrEqual(slowest)
  expect(READ_BYTES).toBeGreaterThanOrEqual(MEASURED.search_web.maxChars)
  expect(MEASURED.teammateFirstCallBytes + READS_AT_ONCE * READ_BYTES).toBeLessThanOrEqual(LINES.reading.stop)
  expect(LOOKUP_MAX_CALLS).toBe(READS_AT_ONCE * 2)
  expect(LOOKUP_MAX_CALLS / READS_AT_ONCE * slowest + HAND_BACK_MS).toBeLessThanOrEqual(TEAM_ANSWER_MS)
})

it('starts three page reads at once on a teammate line, where the fourth waits for room', async () => {
  const open = new Set<number>(), seen: number[] = []
  const gates: (() => void)[] = []
  await runToolSession({ workdir, engine: engine(async (job) => {
    const search = job.tools.find(tool => tool.name === 'search_web')!
    const runs = [0, 1, 2, 3].map(index => search.run({ query: `등대 개방 시간 ${index}` }))
    for (let i = 0; i < 10 && gates.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 0))
    expect(gates).toHaveLength(3)
    for (const go of gates.splice(0)) go()
    while (gates.length < 1) await new Promise(resolve => setTimeout(resolve, 0))
    gates[0]!()
    await Promise.all(runs)
  }, false), tools: [webTool('search_web', 'read', true, async (args) => {
    const index = Number(String(args['query']).slice(-1))
    open.add(index); seen.push(open.size)
    await new Promise<void>(go => gates.push(go))
    open.delete(index)
    return `results for ${String(args['query'])}`
  })] }, '등대 개방 시간 찾아줘', { lookup: true, maxCalls: LOOKUP_MAX_CALLS })
  expect(Math.max(...seen)).toBe(3)
})
