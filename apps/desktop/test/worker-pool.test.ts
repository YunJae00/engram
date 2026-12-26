import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CpuInfo } from 'node:os'
const execFileSpy = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (load) => ({ ...(await load<typeof import('node:child_process')>()), execFile: execFileSpy }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { asBackground, asChore, asPersonJob, buildCap, liveCap, slotted, whileWaitingForPerson, withLease, cpuBusyFromTimes, idleBeyond, insideSlot, nextTarget, parseMacSysctl, sampler, waitLine, withTurnPriority, workerBase, WorkerPool, workerPool, type Sample } from '../src/main/worker-pool.js'
import { currentModelCallContext, withModelCallContext } from '../src/main/model-call-metrics.js'
import { SessionPool, type SessionSdk } from '../src/main/engine-claude-session.js'
import { trimSessions } from '../src/main/engine-sessions.js'
import type { EngineCwd, ToolSessionJob } from 'core'

const GB = 2 ** 30
const MB = 2 ** 20
const healthy: Sample = { freePct: 60, swapGrowthBytes: 0, cpuBusyPct: 10 }
const lowFree: Sample = { freePct: 20, swapGrowthBytes: 0, cpuBusyPct: 10 }
const flush = () => vi.advanceTimersByTimeAsync(0)

function pool(base: number, samples: Sample[] = []) {
  const queue = [...samples]
  const sample = vi.fn(async () => queue.shift() ?? { freePct: 30, swapGrowthBytes: 0, cpuBusyPct: 50 })
  const log = vi.fn()
  const p = new WorkerPool({ base, sample, intervalMs: 5000, log })
  return { p, sample, log, queue }
}

function track(promise: Promise<(() => void) | null>) {
  const state: { release?: (() => void) | null; settled: boolean } = { settled: false }
  void promise.then(r => { state.release = r; state.settled = true })
  return state
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('workerBase', () => {
  it('follows RAM and cores, clamped to 1..8', () => {
    expect(workerBase(8 * GB, 8)).toBe(5)
    expect(workerBase(16 * GB, 10)).toBe(8)
    expect(workerBase(4 * GB, 4)).toBe(2)
    expect(workerBase(2 * GB, 2)).toBe(1)
  })
})

describe('nextTarget', () => {
  it('shrinks on low free memory, swap growth or busy CPU, never below three side by side (or the base when it is smaller)', () => {
    expect(nextTarget({ target: 4, healthy: 1 }, 5, lowFree)).toEqual({ target: 3, healthy: 0 })
    expect(nextTarget({ target: 4, healthy: 0 }, 5, { ...healthy, swapGrowthBytes: 65 * MB })).toEqual({ target: 3, healthy: 0 })
    expect(nextTarget({ target: 4, healthy: 0 }, 5, { ...healthy, cpuBusyPct: 95 })).toEqual({ target: 3, healthy: 0 })
    expect(nextTarget({ target: 3, healthy: 0 }, 5, lowFree)).toEqual({ target: 3, healthy: 0 })
    expect(nextTarget({ target: 2, healthy: 0 }, 2, lowFree)).toEqual({ target: 2, healthy: 0 })
    let windows = { target: 5, healthy: 0 }
    for (let i = 0; i < 20; i++) windows = nextTarget(windows, 5, { freePct: 22, swapGrowthBytes: 0, cpuBusyPct: 30 })
    expect(windows.target).toBe(3)
  })
  it('a busy CPU never takes the target below the open parts of the person\'s job plus one for its result, and low memory still does', () => {
    const hot: Sample = { ...healthy, cpuBusyPct: 96 }
    expect(nextTarget({ target: 6, healthy: 1 }, 8, hot, 5)).toEqual({ target: 6, healthy: 0 })
    expect(nextTarget({ target: 8, healthy: 0 }, 8, hot, 5)).toEqual({ target: 7, healthy: 0 })
    expect(nextTarget({ target: 4, healthy: 0 }, 8, hot, 5)).toEqual({ target: 4, healthy: 0 })
    expect(nextTarget({ target: 6, healthy: 0 }, 8, hot, 2)).toEqual({ target: 5, healthy: 0 })
    expect(nextTarget({ target: 6, healthy: 0 }, 8, { ...hot, freePct: 18 }, 5)).toEqual({ target: 5, healthy: 0 })
    expect(nextTarget({ target: 6, healthy: 0 }, 8, { ...hot, swapGrowthBytes: 80 * MB }, 5)).toEqual({ target: 5, healthy: 0 })
  })
  it('grows only after two healthy samples in a row and never above base', () => {
    let s = { target: 3, healthy: 0 }
    s = nextTarget(s, 4, healthy)
    expect(s.target).toBe(3)
    s = nextTarget(s, 4, { freePct: 30, swapGrowthBytes: 0, cpuBusyPct: 10 })
    s = nextTarget(s, 4, healthy)
    expect(s.target).toBe(3)
    s = nextTarget(s, 4, healthy)
    expect(s.target).toBe(4)
    s = nextTarget(nextTarget(s, 4, healthy), 4, healthy)
    expect(s.target).toBe(4)
  })
})

describe('sampler', () => {
  const platform = process.platform
  afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }) })
  const cpu = (busy: number, idle: number): CpuInfo => ({ model: 'x', speed: 1, times: { user: busy, nice: 0, sys: 0, irq: 0, idle } })

  it('on Windows uses freemem and cpu time deltas and never shells out', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const readings = [[cpu(100, 100), cpu(100, 100)], [cpu(180, 120), cpu(180, 120)]]
    const sysctl = vi.fn(async () => '')
    const fakeOs = { freemem: () => 3 * GB, totalmem: () => 12 * GB, cpus: () => readings.shift() ?? [] }
    const read = sampler({ os: fakeOs, sysctl })
    expect(await read()).toEqual({ freePct: 25, swapGrowthBytes: 0, cpuBusyPct: 0 })
    expect((await read()).cpuBusyPct).toBeCloseTo(80)
    expect(sysctl).not.toHaveBeenCalled()
    expect(execFileSpy).not.toHaveBeenCalled()
  })
  it('on macOS reads memorystatus level and swap growth, falling back when sysctl fails', async () => {
    const outs = ['50\ntotal = 2048.00M  used = 100.00M  free = 1948.00M\n', '45\ntotal = 2048.00M  used = 200.00M  free = 1848.00M\n']
    const sysctl = vi.fn(async () => { const out = outs.shift(); if (!out) throw new Error('gone'); return out })
    const readings = [[cpu(0, 0), cpu(0, 0)], [cpu(50, 50), cpu(50, 50)], [cpu(140, 60), cpu(140, 60)]]
    const fakeOs = { freemem: () => 1 * GB, totalmem: () => 10 * GB, cpus: () => readings.shift() ?? [] }
    const read = sampler({ platform: 'darwin', os: fakeOs, sysctl, cacheMs: 0 })
    expect(await read()).toEqual({ freePct: 50, swapGrowthBytes: 0, cpuBusyPct: 0 })
    expect(await read()).toEqual({ freePct: 45, swapGrowthBytes: 100 * MB, cpuBusyPct: 50 })
    expect(await read()).toEqual({ freePct: 10, swapGrowthBytes: 0, cpuBusyPct: 90 })
    expect(parseMacSysctl('x\nnothing')).toEqual({})
  })
  it('on macOS reuses a reading younger than the cache window, so back-to-back acquires spawn one sysctl', async () => {
    let t = 0
    const sysctl = vi.fn(async () => '50\ntotal = 2048.00M  used = 100.00M  free = 1948.00M\n')
    const fakeOs = { freemem: () => 1 * GB, totalmem: () => 10 * GB, cpus: () => [cpu(0, 0)] }
    const read = sampler({ platform: 'darwin', os: fakeOs, sysctl, now: () => t })
    await read(); await read(); t = 999; await read()
    expect(sysctl).toHaveBeenCalledTimes(1)
    t = 1000; await read()
    expect(sysctl).toHaveBeenCalledTimes(2)
    const p = new WorkerPool({ base: 4, sample: read, log: vi.fn() })
    t = 5000
    const releases = await Promise.all([p.acquire(), p.acquire(), p.acquire()])
    expect(sysctl).toHaveBeenCalledTimes(3)
    for (const r of releases) r?.()
    p.stop()
  })
  it.each(['darwin', 'linux', 'win32'] as const)('on %s a load average of twice the cores with idle CPU times keeps the pool at its target', async (platform) => {
    Object.defineProperty(process, 'platform', { value: platform })
    let ticks = 0
    const fakeOs = { freemem: () => 6 * GB, totalmem: () => 10 * GB, loadavg: () => [8, 8, 8], cpus: () => { ticks += 1000; return [0, 1, 2, 3].map(() => cpu(ticks * 0.05, ticks * 0.95)) } }
    const read = sampler({ platform, os: fakeOs, sysctl: async () => '60\ntotal = 2048.00M  used = 0.00M  free = 2048.00M\n', cacheMs: 0 })
    const p = new WorkerPool({ base: 5, sample: read, log: vi.fn() })
    for (let i = 0; i < 4; i++) await p.sampleNow()
    expect(p.target).toBe(5)
    expect((await read()).cpuBusyPct).toBeCloseTo(5)
    p.stop()
  })
  it('on every platform busy CPU times shrink the pool, as they did on Windows', async () => {
    let ticks = 0
    const fakeOs = { freemem: () => 6 * GB, totalmem: () => 10 * GB, cpus: () => { ticks += 1000; return [0, 1].map(() => cpu(ticks * 0.95, ticks * 0.05)) } }
    const read = sampler({ platform: 'darwin', os: fakeOs, sysctl: async () => '60\ntotal = 2048.00M  used = 0.00M  free = 2048.00M\n', cacheMs: 0 })
    const p = new WorkerPool({ base: 5, sample: read, log: vi.fn() })
    for (let i = 0; i < 3; i++) await p.sampleNow()
    expect(p.target).toBe(3)
    p.stop()
  })
  it('no main-process source reads the load average', () => {
    const dir = fileURLToPath(new URL('../src/main/', import.meta.url))
    const readers = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && /loadavg/.test(readFileSync(`${dir}${file}`, 'utf8')))
    expect(readers).toEqual([])
  })
  it('computes busy percent from cpu times', () => {
    expect(cpuBusyFromTimes([cpu(0, 0)], [cpu(50, 50)])).toBe(50)
    expect(cpuBusyFromTimes([cpu(0, 0)], [])).toBe(0)
  })
})

describe('WorkerPool', () => {
  it('re-reads the target at each acquire before granting', async () => {
    const { p, sample } = pool(5, [lowFree, lowFree])
    const a = track(p.acquire())
    await flush()
    expect(sample).toHaveBeenCalledTimes(1)
    expect(p.target).toBe(4)
    const b = track(p.acquire())
    const c = track(p.acquire())
    const d = track(p.acquire())
    await flush()
    expect(sample).toHaveBeenCalledTimes(2)
    expect(p.target).toBe(3)
    expect([a.settled, b.settled, c.settled, d.settled]).toEqual([true, true, true, false])
  })

  it('grants background turns in FIFO order', async () => {
    const { p } = pool(1)
    const a = track(p.acquire())
    await flush()
    const order: string[] = []
    for (const name of ['B', 'C', 'D']) void p.acquire().then(r => { order.push(name); setTimeout(() => r?.(), 10) })
    await flush()
    a.release?.()
    await vi.advanceTimersByTimeAsync(100)
    expect(order).toEqual(['B', 'C', 'D'])
  })

  it('a chore started from a person\'s turn waits behind queued background turns', async () => {
    const { p } = pool(1)
    const a = track(p.acquire())
    await flush()
    const order: string[] = []
    const take = (name: string) => (r: (() => void) | null) => { order.push(name); setTimeout(() => r?.(), 10) }
    void p.acquire().then(take('queued'))
    await flush()
    void withTurnPriority({ interactive: true }, () => asBackground(() => p.acquire())).then(take('title'))
    await flush()
    a.release?.()
    await vi.advanceTimersByTimeAsync(100)
    expect(order).toEqual(['queued', 'title'])
  })

  it('the pool counts the running and waiting parts of the person\'s job, so its own load on the CPU does not shrink it under them', async () => {
    const hot: Sample = { freePct: 60, swapGrowthBytes: 0, cpuBusyPct: 97 }
    const { p } = pool(5, Array.from({ length: 12 }, () => hot))
    const parts = Array.from({ length: 4 }, () => track(asPersonJob(() => p.acquire())))
    await flush()
    expect(parts.every(part => part.settled)).toBe(true)
    await p.sampleNow()
    await p.sampleNow()
    expect(p.target).toBe(5)
    const result = track(asPersonJob(() => p.acquire()))
    await flush()
    expect(result.settled).toBe(true)
    for (const part of parts) part.release?.()
    result.release?.()
    await p.sampleNow()
    await p.sampleNow()
    await p.sampleNow()
    expect(p.target).toBe(3)
  })

  it('work that outlives the turn it was set off in is a chore: the result step of the person\'s job starts first, the chore when nothing of the job waits, and its model calls are not the turn\'s', async () => {
    const { p } = pool(1)
    const held = track(p.acquire())
    await flush()
    const order: string[] = []
    const take = (name: string) => (r: (() => void) | null) => { order.push(name); setTimeout(() => r?.(), 10) }
    let purpose: string | undefined
    withTurnPriority({ interactive: false, job: true }, () => withModelCallContext({ channel: 'bot-pier', task: 't-pier', turn: 1, purpose: 'task' }, () => {
      setTimeout(() => void asChore(() => { purpose = currentModelCallContext()?.purpose; expect(currentModelCallContext()?.task).toBeUndefined(); return p.acquire() }).then(take('filing')), 5)
    }))
    await vi.advanceTimersByTimeAsync(5)
    void asPersonJob(() => p.acquire()).then(take('result step'))
    void asPersonJob(() => p.acquire()).then(take('late part'))
    await flush()
    expect(order).toEqual([])
    held.release?.()
    await vi.advanceTimersByTimeAsync(100)
    expect(order).toEqual(['result step', 'late part', 'filing'])
    expect(purpose).toBe('memory-maintenance')
  })

  it('the note filing that follows a task result and the tidy pass start as chores', () => {
    const ipc = readFileSync(fileURLToPath(new URL('../src/main/ipc.ts', import.meta.url)), 'utf8')
    expect(ipc).toContain('void asChore(() => processCapture(ctx.paths, ctx.engines, LIBRARIAN_RUN_OPTS))')
    expect(ipc).toContain('setTimeout(() => void asChore(() => autoTidy(ctx)), delayMs)')
  })

  it('with the pool full, a part of the person\'s job goes before chores and schedule parts that waited longer, and behind the person\'s own turn', async () => {
    const { p } = pool(1)
    const held = track(p.acquire())
    await flush()
    const order: string[] = []
    const take = (name: string) => (r: (() => void) | null) => { order.push(name); setTimeout(() => r?.(), 10) }
    void asBackground(() => p.acquire()).then(take('memory'))
    void asBackground(() => p.acquire()).then(take('schedule part'))
    void asPersonJob(() => p.acquire()).then(take('ferry part'))
    void asPersonJob(() => p.acquire()).then(take('harbour part'))
    void withTurnPriority({ interactive: false, job: true }, () => asBackground(() => p.acquire())).then(take('title'))
    await flush()
    expect(order).toEqual([])
    held.release?.()
    await vi.advanceTimersByTimeAsync(100)
    expect(order).toEqual(['ferry part', 'harbour part', 'memory', 'schedule part', 'title'])
  })

  it('a part of the person\'s job never takes the slot past the target that the person\'s own turn may take', async () => {
    const { p } = pool(1)
    const held = track(p.acquire())
    await flush()
    const part = track(asPersonJob(() => p.acquire()))
    await flush()
    expect(part.settled).toBe(false)
    const person = track(withTurnPriority({ interactive: true }, () => p.acquire()))
    await flush()
    expect(person.settled).toBe(true)
    expect(part.settled).toBe(false)
    person.release?.()
    await flush()
    expect(part.settled).toBe(false)
    held.release?.()
    await flush()
    expect(part.settled).toBe(true)
  })

  it('a nested turn of a part of the person\'s job waits in the same class as its parent', async () => {
    const { p } = pool(1)
    const lease = await asPersonJob(() => p.lease())
    lease!.pause()
    const held = track(p.acquire())
    await flush()
    const order: string[] = []
    void asBackground(() => p.acquire()).then(r => { order.push('chore'); r?.() })
    await flush()
    const back = lease!.resume().then(() => { order.push('part') })
    await flush()
    held.release?.()
    await vi.advanceTimersByTimeAsync(10)
    await back
    expect(order[0]).toBe('part')
    lease!.end()
  })

  it('the live process cap follows the machine, not the moment\'s target, so a falling target closes no warm bot', async () => {
    const { p } = pool(5, [lowFree, lowFree])
    expect(liveCap(p)).toBe(5)
    await p.sampleNow()
    await p.sampleNow()
    expect(p.target).toBe(3)
    expect(liveCap(p)).toBe(5)
  })

  it('live and build-role caps per machine size', () => {
    const caps = [[4 * GB, 4], [8 * GB, 8], [16 * GB, 10]].map(([total, cores]) => { const base = workerBase(total!, cores!); return [liveCap({ base }), buildCap({ base })] })
    expect(caps).toEqual([[2, 1], [5, 2], [8, 4]])
  })

  it('a third build-role part waits while two run, and starts when one ends', async () => {
    const { p } = pool(5)
    const first = await p.buildSlot()
    await p.buildSlot()
    const third = track(p.buildSlot().then(free => free))
    await flush()
    expect(third.settled).toBe(false)
    first()
    first()
    await flush()
    expect(third.settled).toBe(true)
  })

  it('every sample reaches its watchers with the old and new target', async () => {
    const { p } = pool(5, [lowFree, healthy])
    const seen: [boolean, number, number][] = []
    p.watch((s, from, to) => seen.push([s.freePct < 25, from, to]))
    await p.sampleNow()
    await p.sampleNow()
    expect(seen).toEqual([[true, 5, 4], [false, 4, 4]])
  })

  it('lets an interactive turn go ahead of background turns', async () => {
    const { p } = pool(1)
    const a = track(p.acquire())
    await flush()
    const order: string[] = []
    const take = (name: string) => (r: (() => void) | null) => { order.push(name); setTimeout(() => r?.(), 10) }
    void p.acquire().then(take('B'))
    void p.acquire().then(take('C'))
    void withTurnPriority({ interactive: true }, () => p.acquire()).then(take('D'))
    await flush()
    a.release?.()
    await vi.advanceTimersByTimeAsync(100)
    expect(order).toEqual(['D', 'B', 'C'])
  })

  it('a person\'s turn never waits behind work nobody is watching: one slot past the target is theirs', async () => {
    const { p } = pool(1)
    const memory = track(withTurnPriority({ interactive: true }, () => asBackground(() => p.acquire())))
    await flush()
    const say = vi.fn()
    const turn = track(withTurnPriority({ interactive: true, say }, () => p.acquire()))
    await flush()
    expect(turn.settled).toBe(true)
    expect(p.running).toBe(2)
    const second = track(withTurnPriority({ interactive: true }, () => p.acquire()))
    const chore = track(p.acquire())
    await flush()
    expect([second.settled, chore.settled]).toEqual([false, false])
    memory.release?.()
    await flush()
    expect([second.settled, chore.settled]).toEqual([false, false])
    turn.release?.()
    await flush()
    expect([second.settled, chore.settled]).toEqual([true, false])
    second.release?.()
    await flush()
    expect(chore.settled).toBe(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(say).not.toHaveBeenCalled()
    chore.release?.()
    expect(p.running).toBe(0)
  })

  it('the person\'s turn does not wait behind background work alone, and a second one of theirs waits as before', async () => {
    const { p } = pool(1)
    const chore = track(p.acquire())
    await flush()
    const say = vi.fn()
    const first = track(withTurnPriority({ interactive: true, say }, () => p.acquire()))
    await flush()
    expect(first.settled).toBe(true)
    expect(p.running).toBe(2)
    const second = track(withTurnPriority({ interactive: true }, () => p.acquire()))
    const later = track(p.acquire())
    await flush()
    expect([second.settled, later.settled]).toEqual([false, false])
    chore.release?.()
    await flush()
    expect([second.settled, later.settled, p.running]).toEqual([false, false, 1])
    first.release?.()
    await flush()
    expect([second.settled, later.settled, p.running]).toEqual([true, false, 1])
    second.release?.()
    await flush()
    expect(later.settled).toBe(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(say).not.toHaveBeenCalled()
  })

  it('drops a waiter aborted while queued without running it', async () => {
    const { p } = pool(1)
    const a = track(withTurnPriority({ interactive: true }, () => p.acquire()))
    await flush()
    const say = vi.fn()
    const abort = new AbortController()
    const b = track(withTurnPriority({ interactive: true, say }, () => p.acquire(abort.signal)))
    await flush()
    abort.abort()
    await flush()
    expect(b).toEqual({ settled: true, release: null })
    expect(p.queued).toBe(0)
    await vi.advanceTimersByTimeAsync(3000)
    expect(say).not.toHaveBeenCalled()
    a.release?.()
    expect(p.running).toBe(0)
  })

  it('releases the slot when a turn fails or is aborted after the grant', async () => {
    const { p } = pool(1)
    const run = (signal?: AbortSignal) => p.acquire(signal).then(release => Promise.reject(new Error('boom')).finally(() => release?.()))
    await expect(run()).rejects.toThrow('boom')
    expect(p.running).toBe(0)
    const abort = new AbortController()
    const turn = p.acquire(abort.signal).then(release => new Promise<void>(resolve => abort.signal.addEventListener('abort', () => { release?.(); resolve() })))
    await flush()
    expect(p.running).toBe(1)
    abort.abort()
    await turn
    expect(p.running).toBe(0)
    const next = track(p.acquire())
    await flush()
    expect(next.settled).toBe(true)
  })

  it('a double release does not free extra capacity', async () => {
    const { p } = pool(1)
    const a = track(p.acquire())
    await flush()
    a.release?.()
    a.release?.()
    expect(p.running).toBe(0)
  })

  it('a shrinking target never aborts running turns; new turns wait', async () => {
    const { p, queue } = pool(5, [healthy, healthy, healthy, healthy, healthy])
    const turns = [track(p.acquire()), track(p.acquire()), track(p.acquire()), track(p.acquire()), track(p.acquire())]
    await flush()
    expect(p.running).toBe(5)
    queue.splice(0, queue.length, lowFree, lowFree)
    await p.sampleNow()
    await p.sampleNow()
    expect(p.target).toBe(3)
    const waiting = track(p.acquire())
    await flush()
    expect(p.target).toBe(3)
    expect(p.running).toBe(5)
    turns[0]!.release?.()
    turns[1]!.release?.()
    await flush()
    expect(waiting.settled).toBe(false)
    turns[2]!.release?.()
    await flush()
    expect(waiting.settled).toBe(true)
  })

  it('a tool of a slotted job runs in its turn\'s slot, so a nested turn from a tool call borrows it instead of waiting forever', async () => {
    const { p } = pool(1)
    const outer = (await p.lease())!
    let nested = false
    const job = slotted({ tools: [{ name: 'ask_teammate', description: '', argsSchema: {}, run: async () => { const inner = await p.lease(); nested = !!inner; inner?.end(); return 'ok' } }] } as unknown as ToolSessionJob, outer)
    await expect(job.tools[0]!.run({})).resolves.toBe('ok')
    expect(nested).toBe(true)
    expect(p.running).toBe(1)
    outer.end()
  })

  it('a turn started from inside a slot takes no slot of its own', async () => {
    const { p } = pool(1)
    track(p.acquire())
    await flush()
    const nested = track(insideSlot(() => p.acquire()))
    await flush()
    expect(nested.settled).toBe(true)
    expect(p.running).toBe(1)
  })

  it('a turn is told how long it waited for its slot, through acquire and through a lease', async () => {
    const { p } = pool(1)
    const a = track(p.acquire())
    await flush()
    const waits: number[] = []
    const viaAcquire = track(withTurnPriority({ interactive: false, waited: ms => waits.push(ms) }, () => p.acquire()))
    await vi.advanceTimersByTimeAsync(1500)
    a.release?.()
    await flush()
    expect(viaAcquire.settled).toBe(true)
    expect(waits).toEqual([1500])
    const leased = withTurnPriority({ interactive: false, waited: ms => waits.push(ms) }, () => p.lease())
    await vi.advanceTimersByTimeAsync(700)
    viaAcquire.release?.()
    await flush()
    ;(await leased)?.end()
    expect(waits).toEqual([1500, 700])
    p.stop()
  })

  it('a waiting interactive turn says once after 2 s, in the thread language', async () => {
    for (const korean of [true, false]) {
      const { p } = pool(1)
      const a = track(withTurnPriority({ interactive: true }, () => p.acquire()))
      await flush()
      const say = vi.fn()
      void withTurnPriority({ interactive: true, korean, say }, () => p.acquire())
      await vi.advanceTimersByTimeAsync(1999)
      expect(say).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(say).toHaveBeenCalledTimes(1)
      expect(say).toHaveBeenCalledWith(waitLine(korean))
      await vi.advanceTimersByTimeAsync(5000)
      expect(say).toHaveBeenCalledTimes(1)
      a.release?.()
      p.stop()
    }
    expect(waitLine(true)).toBe('앞 일 끝나는 대로 바로 할게요.')
    const { p } = pool(1)
    const say = vi.fn()
    void withTurnPriority({ interactive: true, say }, () => p.acquire())
    await vi.advanceTimersByTimeAsync(3000)
    expect(say).not.toHaveBeenCalled()
  })
})

describe('leases', () => {
  it('nested turns at target 1 borrow the parent\'s slot one at a time and never wait on the parent', async () => {
    const { p } = pool(1)
    const parent = await p.lease()
    let active = 0, peak = 0
    const helper = () => withLease(parent!, () => insideSlot(async () => {
      const lease = await p.lease()
      active++; peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 10))
      active--; lease?.end()
    }))
    const done = Promise.all([helper(), helper(), helper()])
    await vi.advanceTimersByTimeAsync(100)
    await done
    expect(peak).toBe(1)
    expect(p.running).toBe(1)
    parent!.end()
    expect(p.running).toBe(0)
  })

  it('a nested turn takes a free slot when one is open, else borrows the parent\'s, never past the target', async () => {
    const { p } = pool(2)
    const parent = await p.lease()
    const a = await withLease(parent!, () => insideSlot(() => p.lease()))
    expect(p.running).toBe(2)
    const b = await withLease(parent!, () => insideSlot(() => p.lease()))
    expect(p.running).toBe(2)
    let third = false
    const c = withLease(parent!, () => insideSlot(() => p.lease())).then(l => { third = true; return l })
    await flush()
    expect(third).toBe(false)
    b!.end(); await flush()
    expect(third).toBe(true)
    expect(p.running).toBe(2)
    ;(await c)!.end(); a!.end(); parent!.end()
    expect(p.running).toBe(0)
  })

  it('a turn waiting for the person lends its slot and takes it back after the answer', async () => {
    const { p } = pool(1)
    const parent = await p.lease()
    let answer!: (v: string) => void
    const asked = withLease(parent!, () => whileWaitingForPerson(() => new Promise<string>(resolve => { answer = resolve })))
    await flush()
    expect(p.running).toBe(0)
    const chat = track(withTurnPriority({ interactive: true }, () => p.acquire()))
    await flush()
    expect(chat.settled).toBe(true)
    answer('approve')
    await flush()
    let back = false
    void asked.then(() => { back = true })
    await flush()
    expect(back).toBe(false)
    chat.release?.()
    await flush()
    expect(back).toBe(true)
    expect(await asked).toBe('approve')
    expect(p.running).toBe(1)
    parent!.end()
    expect(p.running).toBe(0)
  })

  it('a turn stopped while waiting to take its slot back holds nothing', async () => {
    const { p } = pool(1)
    const abort = new AbortController()
    const parent = await p.lease(abort.signal)
    const other = track(Promise.resolve(null))
    let answer!: () => void
    const asked = withLease(parent!, () => whileWaitingForPerson(() => new Promise<void>(resolve => { answer = resolve })))
    await flush()
    const busy = await p.acquire()
    answer(); await flush()
    abort.abort(); await flush()
    await asked
    parent!.end()
    busy?.()
    expect(p.running).toBe(0)
    expect(other.settled).toBe(true)
  })
})

describe('borrowed leases', () => {
  it('a borrowed child waiting for the person lends the slot at target 1 and gets it back after the answer', async () => {
    const { p } = pool(1)
    const parent = await p.lease()
    const child = await withLease(parent!, () => insideSlot(() => p.lease()))
    expect(p.running).toBe(1)
    let answer!: () => void
    let resumed = false
    const asked = withLease(child!, () => whileWaitingForPerson(() => new Promise<void>(resolve => { answer = resolve }))).then(() => { resumed = true })
    await flush()
    expect(p.running).toBe(0)
    const chat = track(withTurnPriority({ interactive: true }, () => p.acquire()))
    await flush()
    expect(chat.settled).toBe(true)
    answer(); await flush()
    expect(resumed).toBe(false)
    chat.release?.(); await flush()
    await asked
    expect(resumed).toBe(true)
    expect(p.running).toBe(1)
    child!.end(); parent!.end()
    expect(p.running).toBe(0)
  })

  it('ending a parent while its borrowed child runs keeps the slot until the child ends', async () => {
    const { p } = pool(1)
    const parent = await p.lease()
    const child = await withLease(parent!, () => insideSlot(() => p.lease()))
    parent!.end()
    expect(p.running).toBe(1)
    const next = track(p.acquire())
    await flush()
    expect(next.settled).toBe(false)
    child!.end(); await flush()
    expect(next.settled).toBe(true)
    next.release?.()
    expect(p.running).toBe(0)
  })

  it('a child ended before its own grandchild keeps the slot until the grandchild ends', async () => {
    const { p } = pool(1)
    const root = await p.lease()
    const child = await withLease(root!, () => insideSlot(() => p.lease()))
    const grandchild = await withLease(child!, () => insideSlot(() => p.lease()))
    root!.end(); child!.end()
    expect(p.running).toBe(1)
    const next = track(p.acquire())
    await flush()
    expect(next.settled).toBe(false)
    grandchild!.end(); await flush()
    expect(next.settled).toBe(true)
    next.release?.()
    expect(p.running).toBe(0)
  })

  it('a grandchild waiting for the person also lends the slot', async () => {
    const { p } = pool(1)
    const parent = await p.lease()
    const child = await withLease(parent!, () => insideSlot(() => p.lease()))
    const grandchild = await withLease(child!, () => insideSlot(() => p.lease()))
    let answer!: () => void
    const asked = withLease(grandchild!, () => whileWaitingForPerson(() => new Promise<void>(resolve => { answer = resolve })))
    await flush()
    expect(p.running).toBe(0)
    answer(); await asked
    expect(p.running).toBe(1)
    grandchild!.end(); child!.end(); parent!.end()
    expect(p.running).toBe(0)
  })
})

describe('leases through a warm session', () => {
  const sdk: SessionSdk = {
    createSdkMcpServer: (options) => options,
    tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
    query: ({ prompt, options }) => {
      const server = (options?.['mcpServers'] as Record<string, { tools: { handler(args: unknown): Promise<{ content: { text: string }[] }> }[] }>)['engram']!
      async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
        for await (const message of prompt) {
          void message
          const said = await server.tools[0]!.handler({})
          yield { type: 'assistant', message: { content: [{ type: 'text', text: said.content[0]!.text }] } }
          yield { type: 'result', subtype: 'success', result: said.content[0]!.text }
        }
      }
      return Object.assign(run(), { interrupt: async () => undefined }) as never
    },
  }

  it('each turn of a reused session lends its own slot to nested turns and approval waits, at target 1', async () => {
    vi.useRealTimers()
    const { p } = pool(1)
    const sessions = new SessionPool()
    const seen: string[] = []
    const job = (name: string): ToolSessionJob => ({
      workdir: '/tmp' as EngineCwd, system: 'rules', prompt: name, maxCalls: 4, sessionKey: 'chat',
      tools: [{ name: 'helper', description: 'helper', argsSchema: { type: 'object', properties: {} }, run: async () => {
        const nested = await p.lease()
        seen.push(`${name} nested running=${p.running}`)
        nested?.end()
        await whileWaitingForPerson(async () => { seen.push(`${name} waiting running=${p.running}`) })
        return 'ok'
      } }],
    })
    const spec = { sdk, binary: 'claude', workdir: '/tmp', model: 'fixture' }
    try {
      for (const name of ['first', 'second']) {
        const lease = await p.lease()
        const result = await Promise.race([withLease(lease!, () => sessions.run(job(name), spec)), new Promise(resolve => setTimeout(() => resolve('stuck'), 2000))])
        expect(result).not.toBe('stuck')
        lease!.end()
        expect(p.running).toBe(0)
      }
      expect(seen).toEqual(['first nested running=1', 'first waiting running=0', 'second nested running=1', 'second waiting running=0'])
    } finally { sessions.closeAll(); vi.useFakeTimers() }
  })
})

describe('idle warm-session cap', () => {
  it('idleBeyond keeps busy plus idle within the cap, least recently used idle first, and at most idleMax idle', () => {
    const rows = [{ key: 'a', busy: false, lastUsed: 1 }, { key: 'b', busy: true, lastUsed: 0 }, { key: 'c', busy: false, lastUsed: 3 }, { key: 'd', busy: false, lastUsed: 2 }]
    expect(idleBeyond(rows, 2)).toEqual(['a', 'd'])
    expect(idleBeyond(rows, 1)).toEqual(['a', 'd', 'c'])
    expect(idleBeyond(rows, 5)).toEqual([])
    expect(idleBeyond(rows, 5, 1)).toEqual(['a', 'd'])
  })

  const fake = (busy: boolean, lastUsed: number) => ({ busy, lastUsed, stale: false, signature: '', turns: 1, matches: () => true, close: vi.fn() })
  type Inner = { table: { held: Map<string, unknown>; keep(key: string, session: unknown): void }; spare: unknown }

  it('the live cap counts busy and idle sessions of every table, the spare included, and never closes a busy one', () => {
    const cap = liveCap(workerPool)
    const one = new SessionPool(), other = new SessionPool()
    const a = one as unknown as Inner, b = other as unknown as Inner
    const busy = fake(true, 0), old = fake(false, 1), spare = fake(false, 2)
    const recent = Array.from({ length: cap }, (_, at) => fake(false, 10 + at))
    a.table.held.set('p:busy', busy).set('p:old', old)
    recent.forEach((session, at) => b.table.held.set(`p:recent-${at}`, session))
    b.spare = { session: spare, cwd: '/tmp/x' }
    trimSessions()
    expect(busy.close).not.toHaveBeenCalled()
    expect(old.close).toHaveBeenCalled()
    expect(spare.close).toHaveBeenCalled()
    expect(recent.filter(session => session.close.mock.calls.length).length).toBe(1)
    expect(recent[0]!.close).toHaveBeenCalled()
    expect(b.spare).toBeNull()
    expect(a.table.held.size + b.table.held.size).toBe(cap)
    one.closeAll(); other.closeAll()
  })

  it('opening one more session past the cap closes the least recently used idle one, never the new one or a busy one', () => {
    const cap = liveCap(workerPool)
    const sessions = new SessionPool(), inner = sessions as unknown as Inner
    const busy = fake(true, 0)
    const idle = Array.from({ length: cap - 1 }, (_, at) => fake(false, 1 + at))
    inner.table.held.set('p:busy', busy)
    idle.forEach((session, at) => inner.table.held.set(`p:idle-${at}`, session))
    const opened = fake(false, 0)
    inner.table.keep('p:new', opened)
    expect(opened.close).not.toHaveBeenCalled()
    expect(busy.close).not.toHaveBeenCalled()
    expect(inner.table.held.size).toBe(Math.max(cap, 2))
    if (idle.length) expect(idle[0]!.close).toHaveBeenCalled()
    sessions.closeAll()
  })

  it('a low-memory sample leaves one idle session, the newest, and keeps every busy one', async () => {
    const cap = liveCap(workerPool)
    const sessions = new SessionPool(), inner = sessions as unknown as Inner
    const busy = fake(true, 0)
    const idle = Array.from({ length: Math.max(2, cap - 1) }, (_, at) => fake(false, 1 + at))
    inner.table.held.set('p:busy', busy)
    idle.forEach((session, at) => inner.table.held.set(`p:idle-${at}`, session))
    const shared = workerPool as unknown as { sample: () => Promise<Sample> }
    const before = { sample: shared.sample, target: workerPool.target }
    shared.sample = async () => lowFree
    try { await workerPool.sampleNow() } finally { shared.sample = before.sample; workerPool.target = before.target }
    expect(busy.close).not.toHaveBeenCalled()
    expect(idle.filter(session => !session.close.mock.calls.length)).toEqual(cap > 1 ? [idle.at(-1)] : [])
    sessions.closeAll()
  })
})
