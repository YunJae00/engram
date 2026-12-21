import { afterEach, expect, it, vi } from 'vitest'
import { endsClean, runToolSession, TURN_SETTLE_MS } from '../src/agent-session.js'
import type { Engine, ToolSessionJob } from '../src/engine/types.js'
import { pageTools } from '../src/bot-page-tools.js'
import { pageReport } from '../src/page-report.js'
import type { WebCourier } from '../src/web-types.js'
import { successfulTurnSteps } from '../src/routine-record.js'

const SESSION_STALL_MS = 300_000
const REPEAT_LIMIT = 4

afterEach(() => { vi.useRealTimers() })

it.each([true, false])('counts native tool activity without treating it as verified evidence (success=%s)', async ok => {
  vi.useFakeTimers()
  let job!: ToolSessionJob
  let finish!: (result: { answer: string }) => void
  const engine = { id: 'claude', runTools: (next: ToolSessionJob) => { job = next; return new Promise(resolve => { finish = resolve }) } } as unknown as Engine
  const onCall = vi.fn(), onResult = vi.fn()
  const pending = runToolSession({ engine, workdir: process.cwd(), tools: [] } as never, 'Read', {
    native: { cwd: process.cwd(), readRoots: [], decide: async () => ({ behavior: 'allow' }), onCall, onResult },
  })
  await vi.advanceTimersByTimeAsync(SESSION_STALL_MS - 10_000)
  job.native!.onCall!('Bash', { command: 'python report.py' })
  await vi.advanceTimersByTimeAsync(SESSION_STALL_MS + 10_000)
  expect(job.signal?.aborted).toBe(false)
  job.native!.onResult!('Bash', ok)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(job.signal?.aborted).toBe(false)
  expect(onCall).toHaveBeenCalledWith('Bash', { command: 'python report.py' })
  expect(onResult).toHaveBeenCalledWith('Bash', ok)
  finish({ answer: 'Read' })
  const result = await pending
  expect(result.steps).toMatchObject([{ tool: 'Bash', args: { command: 'python report.py' }, committed: true }])
  expect(successfulTurnSteps(result.steps)).toHaveLength(ok ? 1 : 0)
  expect(result.incomplete).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it('counts model tokens without a UI subscriber and does not interrupt an active tool', async () => {
  vi.useFakeTimers()
  let job!: ToolSessionJob
  let finish!: (result: { answer: string }) => void
  let finishTool!: () => void
  const engine = { id: 'claude', runTools: (next: ToolSessionJob) => { job = next; return new Promise(resolve => { finish = resolve }) } } as unknown as Engine
  const tool = { name: 'read_open_page', description: 'read', run: () => new Promise<string>(resolve => { finishTool = () => resolve('page') }) }
  const pending = runToolSession({ engine, workdir: process.cwd(), tools: [tool] } as never, 'Read')
  await vi.advanceTimersByTimeAsync(SESSION_STALL_MS - 10_000)
  job.onToken?.('Still working')
  await vi.advanceTimersByTimeAsync(20_000)
  expect(job.signal?.aborted).toBe(false)
  const reading = job.tools[0]!.run({})
  await vi.advanceTimersByTimeAsync(SESSION_STALL_MS + 10_000)
  expect(job.signal?.aborted).toBe(false)
  finishTool(); await reading
  finish({ answer: 'Read' })
  expect((await pending).incomplete).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it('allows a silent model to keep working until the user stops it', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  let job!: ToolSessionJob
  const engine = { runTools: (next: ToolSessionJob) => { job = next; return new Promise(() => {}) } } as unknown as Engine
  const pending = runToolSession({ engine, workdir: process.cwd(), tools: [] } as never, 'Think', { signal: controller.signal })
  const stopped = expect(pending).rejects.toThrow('Stopped by user')
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(job.signal?.aborted).toBe(false)
  controller.abort(new Error('Stopped by user'))
  await stopped
  expect(vi.getTimerCount()).toBe(0)
})

it('returns repeated tool results without host progress judgement', async () => {
  let presses = 0
  const said: string[] = []
  const press = { name: 'press', description: 'press', argsSchema: {}, run: async () => { presses++; return `Observation page-1/0/${presses}; control numbers belong only to this reading.\npage "Form": nothing changed\n#3 [button] Save` } }
  const engine = {
    id: 'claude', desktopToolIsolation: true,
    detect: async () => ({ installed: true, loggedIn: true }),
    async *run() { yield { type: 'result', text: '' } },
    runTools: async (job: ToolSessionJob) => {
      const call = job.tools.find(tool => tool.name === 'press')!
      for (let i = 0; i <= REPEAT_LIMIT; i++) said.push(String(await call.run({ target: '#3' })))
      said.push(String(await call.run({ target: 'Cancel' })))
      return { answer: 'done' }
    },
  } as unknown as Engine
  await runToolSession({ engine, workdir: process.cwd(), tools: [press] } as never, 'Save the form')
  expect(presses).toBe(REPEAT_LIMIT + 2)
  expect(said[REPEAT_LIMIT]).toContain('nothing changed')
  expect(said[REPEAT_LIMIT + 1]).toContain('nothing changed')
})

function pageSession(courier: WebCourier, act: (job: ToolSessionJob) => Promise<void>, maxCalls?: number) {
  const engine = { runTools: async (job: ToolSessionJob) => { await act(job); return { answer: 'done' } } } as unknown as Engine
  const tools = [...pageTools({}, courier), {
    name: 'read_open_page', description: 'read', run: async () => pageReport(await courier.readOpen!()),
  }]
  return runToolSession({ engine, workdir: process.cwd(), tools } as never, 'Use the page', { maxCalls })
}

it('allows opening the same menu again after closing it', async () => {
  let opened = false, revision = 0
  const press = vi.fn(async () => { opened = true; return { ok: true, changed: true } })
  const courier: WebCourier = {
    fetchPage: async () => { throw new Error('unexpected navigation') },
    readOpen: async () => ({ url: 'https://example.test', title: 'Menu', text: opened ? 'Details open' : 'Details closed',
      controls: ['#1 [button] Details'], observation: { page: 'page-1', document: 0, revision: ++revision } }),
    press,
    pressKey: async () => { opened = false; return { ok: true, changed: true } },
  }
  await pageSession(courier, async job => {
    const open = job.tools.find(tool => tool.name === 'press')!
    const close = job.tools.find(tool => tool.name === 'press_key')!
    for (let i = 0; i < 2; i++) {
      await open.run({ target: 'Details' })
      await close.run({ key: 'Escape' })
    }
    await open.run({ target: 'Details' })
  })
  expect(press).toHaveBeenCalledTimes(3)
  expect(opened).toBe(true)
})

it('allows retrying Save after correcting the validation fault', async () => {
  let name = '', revision = 0
  const press = vi.fn(async () => ({ ok: true, changed: false }))
  const courier: WebCourier = {
    fetchPage: async () => { throw new Error('unexpected navigation') },
    readOpen: async () => ({ url: 'https://example.test/form', title: 'Form', text: `Name: ${name}`,
      faults: name ? [] : ['Name required'], controls: ['#1 [textbox] Name', '#2 [button] Save'],
      observation: { page: 'page-1', document: 0, revision: ++revision } }),
    press,
    typeText: async (_target, text) => { name = text; return { ok: true } },
  }
  await pageSession(courier, async job => {
    const save = job.tools.find(tool => tool.name === 'press')!
    await save.run({ target: 'Save' })
    await save.run({ target: 'Save' })
    await job.tools.find(tool => tool.name === 'type_text')!.run({ target: 'Name', reader: 'app', text: 'Alice', enter: false })
    await save.run({ target: 'Save' })
  })
  expect(name).toBe('Alice')
  expect(press).toHaveBeenCalledTimes(3)
})

it('lets the model decide after repeated observations', async () => {
  let revision = 0
  const press = vi.fn(async () => ({ ok: true, changed: false }))
  const courier: WebCourier = {
    fetchPage: async () => { throw new Error('unexpected navigation') },
    readOpen: async () => ({ url: 'https://example.test', title: 'Menu', text: 'Unchanged page',
      controls: ['#1 [button] Details'], observation: { page: 'page-1', document: 0, revision: ++revision } }),
    press,
  }
  let refused = ''
  await pageSession(courier, async job => {
    const open = job.tools.find(tool => tool.name === 'press')!
    const read = job.tools.find(tool => tool.name === 'read_open_page')!
    for (let i = 0; i < REPEAT_LIMIT; i++) {
      await open.run({ target: 'Details' })
      await read.run({})
    }
    refused = String(await open.run({ target: 'Details' }))
  })
  expect(press).toHaveBeenCalledTimes(REPEAT_LIMIT + 1)
  expect(refused).toContain('nothing on the page changed')
})

it('respects an explicit call budget while still reporting unchanged actions as unfinished', async () => {
  const press = vi.fn(async () => ({ ok: true, changed: false }))
  const courier: WebCourier = {
    fetchPage: async () => { throw new Error('unexpected navigation') },
    readOpen: async () => ({ url: 'https://example.test', title: 'Menu', text: 'Unchanged page', controls: ['#1 [button] Details'] }),
    press,
  }
  const said: string[] = []
  const result = await pageSession(courier, async job => {
    const open = job.tools.find(tool => tool.name === 'press')!
    for (let i = 0; i < 4; i++) said.push(String(await open.run({ target: 'Details' })))
  }, 3)
  expect(press).toHaveBeenCalledTimes(3)
  expect(said[2]).toContain('nothing on the page changed')
  expect(said[3]).toContain('No more calls.')
  expect(result.steps).toHaveLength(3)
  expect(result.steps[2]!.observation).toContain('nothing on the page changed')
  expect(successfulTurnSteps(result.steps)).toEqual([])
  expect(result.stopped).toBe('calls')
  expect(result.answer).toBe('done')
})

it('allows a different key or search after failures instead of locking the entire page', async () => {
  const failure = new Error('The page has not exposed readable content after waiting.')
  const pressKey = vi.fn(async () => { throw failure })
  const readOpen = vi.fn(async () => { throw failure })
  const said: string[] = []
  await pageSession({ fetchPage: readOpen, readOpen, pressKey, look: async () => ({ data: 'image', mimeType: 'image/jpeg' }) }, async job => {
    const call = (name: string, args: Record<string, unknown>) => job.tools.find(tool => tool.name === name)!.run(args)
    for (const key of ['Escape', 'Tab', 'Space']) {
      said.push(String(await call('press_key', { key })))
      await call('look', {})
    }
    for (const find of ['Hours', 'Access', 'Schedule']) said.push(String(await call('read_open_page', { find })))
  })
  expect(pressKey).toHaveBeenCalledTimes(3)
  expect(readOpen).toHaveBeenCalledTimes(3)
  expect(said[2]).toContain('has not exposed readable content')
  expect(said[5]).toContain('has not exposed readable content')
})

it('does not count a permission card waiting on the person as a stall', async () => {
  vi.useFakeTimers()
  let job!: ToolSessionJob
  let finish!: (result: { answer: string }) => void
  let answer!: (decision: { behavior: 'allow' }) => void
  const engine = { id: 'claude', runTools: (next: ToolSessionJob) => { job = next; return new Promise(resolve => { finish = resolve }) } } as unknown as Engine
  const pending = runToolSession({ engine, workdir: process.cwd(), tools: [] } as never, 'Run it', {
    native: { cwd: process.cwd(), readRoots: [], decide: () => new Promise(resolve => { answer = resolve }) },
  })
  await vi.advanceTimersByTimeAsync(10_000)
  const decided = job.native!.decide('Bash', { command: 'python report.py' }, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(SESSION_STALL_MS * 3)
  expect(job.signal?.aborted).toBe(false)
  answer({ behavior: 'allow' })
  expect(await decided).toEqual({ behavior: 'allow' })
  await vi.advanceTimersByTimeAsync(SESSION_STALL_MS + 10_000)
  expect(job.signal?.aborted).toBe(false)
  finish({ answer: '' })
  await pending
})

it('ends a native call with a missing result hook even when the engine ignores cancellation', async () => {
  vi.useFakeTimers()
  let job!: ToolSessionJob
  const onResult = vi.fn()
  const engine = { runTools: (next: ToolSessionJob) => { job = next; return new Promise(() => {}) } } as unknown as Engine
  const pending = runToolSession({ engine, workdir: process.cwd(), tools: [] } as never, 'Run', {
    native: { cwd: process.cwd(), readRoots: [], decide: async () => ({ behavior: 'allow' }), onResult },
  })
  await vi.advanceTimersByTimeAsync(0)
  job.native!.onCall!('Bash', {})
  await vi.advanceTimersByTimeAsync(425_000)
  expect((await pending).incomplete).toContain('Bash took longer than 420s')
  expect(job.signal?.aborted).toBe(true)
  job.native!.onResult!('Bash', true)
  expect(onResult).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('pauses the native in-flight deadline while its approval is waiting', async () => {
  vi.useFakeTimers()
  let job!: ToolSessionJob
  let answer!: (decision: { behavior: 'allow' }) => void
  const engine = { runTools: (next: ToolSessionJob) => { job = next; return new Promise(() => {}) } } as unknown as Engine
  const pending = runToolSession({ engine, workdir: process.cwd(), tools: [] } as never, 'Write', {
    native: { cwd: process.cwd(), readRoots: [], decide: () => new Promise(resolve => { answer = resolve }) },
  })
  await vi.advanceTimersByTimeAsync(0)
  job.native!.onCall!('Write', {})
  const approval = job.native!.decide('Write', {}, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(job.signal?.aborted).toBe(false)
  answer({ behavior: 'allow' })
  await approval
  await vi.advanceTimersByTimeAsync(50_000)
  expect((await pending).incomplete).toContain('Write took longer than 45s')
})

it('pauses a running procedure at a human wall, then spends only its remaining execution budget', async () => {
  vi.useFakeTimers()
  let waiting = false
  let signal: AbortSignal | undefined
  let observation = ''
  const tool = { name: 'run_procedure', description: 'replay', run: (_args: unknown, context: { signal: AbortSignal }) => {
    signal = context.signal
    return new Promise<string>(() => {})
  } }
  const engine = { runTools: async (job: ToolSessionJob) => {
    observation = String(await job.tools[0]!.run({}))
    return { answer: 'Stopped' }
  } } as unknown as Engine
  const pending = runToolSession({ engine, workdir: process.cwd(), tools: [tool] } as never, 'Replay', {
    waitingForPerson: () => waiting,
  })
  await vi.advanceTimersByTimeAsync(300_000)
  waiting = true
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(signal?.aborted).toBe(false)
  waiting = false
  await vi.advanceTimersByTimeAsync(120_000)
  await pending
  expect(signal?.aborted).toBe(true)
  expect(observation).toContain('run_procedure took longer than 420s')
  expect(vi.getTimerCount()).toBe(0)
})

it('hands back a refusal the host gives for a native write it never decided, and none for one it allowed', async () => {
  let job!: ToolSessionJob
  const engine = { id: 'codex', runTools: (next: ToolSessionJob) => { job = next; return new Promise(() => {}) } } as unknown as Engine
  void runToolSession({ engine, workdir: process.cwd(), tools: [] } as never, 'Save', {
    native: { cwd: process.cwd(), readRoots: [], decide: async () => ({ behavior: 'allow' }), onCall: (_name, input) => `route ${String(input['file_path'])}` },
  })
  await vi.waitFor(() => expect(job).toBeDefined())
  expect(job.native!.onCall!('Write', { file_path: 'a/b.md' })).toBe('route a/b.md')
  await job.native!.decide('Write', { file_path: 'a/c.md' }, new AbortController().signal)
  expect(job.native!.onCall!('Write', { file_path: 'a/c.md' })).toBeUndefined()
})

it('counts the wait for a stopped turn\'s end from when its commands are gone, since the runtime is held while they end', async () => {
  vi.useFakeTimers()
  const ending = (ms: number, clean = true): Promise<boolean> => new Promise(go => setTimeout(() => go(clean), ms))
  let report!: () => void
  const late = endsClean(ending(TURN_SETTLE_MS * 3), done => { report = done })
  await vi.advanceTimersByTimeAsync(TURN_SETTLE_MS * 3 + TURN_SETTLE_MS / 2)
  report()
  expect(await late).toBe(true)
  const silent = endsClean(ending(TURN_SETTLE_MS * 3), () => undefined)
  let settled: boolean | undefined
  void silent.then(one => { settled = one })
  await vi.advanceTimersByTimeAsync(TURN_SETTLE_MS * 3 + TURN_SETTLE_MS - 1)
  expect(settled).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  expect(settled).toBe(false)
  const leftover = endsClean(ending(10, false), done => done())
  await vi.advanceTimersByTimeAsync(10)
  expect(await leftover).toBe(false)
  expect(await endsClean(Promise.reject(new Error('gone')), done => done())).toBe(false)
})
