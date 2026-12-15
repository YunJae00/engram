import { afterAll, afterEach, beforeEach, expect, vi } from 'vitest'
import { relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const OWN = fileURLToPath(import.meta.url), REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const TEST_CODE = /(^|\/)test\/|\.test\.(ts|mjs)$/
const REAL_PROCESS = process.env['ENGRAM_REAL_PROCESS_TESTS'] === '1'
const STARTED_MS = 10_000, HELD = -1
const realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval, realDateNow = Date.now, realHrtime = process.hrtime
const real = performance.now.bind(performance)
const reads = new Set<string>(), waited = new Set<string>()
let running: object | undefined, allowed = false

function caller(): string | undefined {
  const prepare = Error.prepareStackTrace, limit = Error.stackTraceLimit
  Error.prepareStackTrace = (_, sites) => sites
  Error.stackTraceLimit = 8
  const sites = new Error().stack as unknown as NodeJS.CallSite[]
  Error.prepareStackTrace = prepare
  Error.stackTraceLimit = limit
  const file = sites.map(site => site.getFileName()).find(name => name && !name.startsWith('node:') && name !== OWN)
  return file && relative(REPO, file.startsWith('file:') ? fileURLToPath(file) : file).split(sep).join('/')
}

const inTest = (at: string | undefined): at is string => at !== undefined && TEST_CODE.test(at)
const inProduct = (at: string | undefined): at is string => at !== undefined && !at.startsWith('..') && !at.includes('node_modules/')
const read = (clock: string, stamps = false): void => { const at = REAL_PROCESS && stamps ? undefined : caller(); if (inTest(at)) reads.add(`reads the real ${clock} in ${at}`) }
const fired = <A extends unknown[]>(work: (...args: A) => void, ms: unknown, at: string) => {
  const armed = running
  return (...args: A): void => { if (armed && armed === running) waited.add(`waits on a real ${ms} ms timer armed in ${at}`); work(...args) }
}

globalThis.setTimeout = Object.assign((work: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const at = REAL_PROCESS || !(Number(ms) > 0) ? undefined : caller()
  if (inTest(at)) waited.add(`sleeps on the real setTimeout in ${at}`)
  return realTimeout(inProduct(at) && !inTest(at) ? fired(work, ms, at) : work, ms, ...args)
}, realTimeout) as typeof setTimeout
globalThis.setInterval = Object.assign((...args: Parameters<typeof setInterval>) => {
  const at = REAL_PROCESS ? undefined : caller()
  if (inTest(at)) waited.add(`polls on the real setInterval in ${at}`)
  return realInterval(...args)
}, realInterval) as typeof setInterval
Date.now = () => { read('Date', true); return realDateNow() }
globalThis.Date = new Proxy(Date, {
  construct: (target, args, fresh) => { if (args.length === 0) read('Date', true); return Reflect.construct(target, args, fresh) as object },
  apply: (target, self, args) => { read('Date', true); return Reflect.apply(target, self, args) as string },
})
performance.now = () => { read('performance.now'); return real() }
process.hrtime = Object.assign((time?: [number, number]) => { read('process.hrtime'); return realHrtime(time) }, { bigint: () => { read('process.hrtime'); return realHrtime.bigint() } })

export const allowance = (): void => { allowed = true }

type Sleep = typeof import('node:timers/promises').setTimeout
const asleep = vi.hoisted(() => ({ count: 0 }))
vi.mock('node:timers/promises', async original => {
  const real = await original<typeof import('node:timers/promises')>()
  return { ...real, setTimeout: ((...args: Parameters<Sleep>) => { const at = REAL_PROCESS ? undefined : caller(); if (inTest(at)) waited.add(`sleeps on node:timers/promises in ${at}`); if (args[2]?.signal) return real.setTimeout(...args); asleep.count++; return real.setTimeout(...args).finally(() => { asleep.count-- }) }) as Sleep }
})

const immediate = setImmediate
export const wallClock = { now: real }
const wall = (): number => wallClock.now()
const turn = () => new Promise(next => immediate(next))

export async function settled<T>(work: T | PromiseLike<T>): Promise<Awaited<T>> {
  let over = false
  const out = Promise.resolve(work).finally(() => { over = true })
  out.catch(() => undefined)
  for (let last = wall(); !over;) {
    await turn()
    const spent = Math.floor(wall() - last)
    if (spent > 0) { last += spent; await vi.advanceTimersByTimeAsync(spent) }
  }
  return out
}

export async function ripe(done: () => boolean | Promise<boolean>, step = 1_000, bound = remaining()): Promise<void> {
  const until = wall() + bound
  while (!await settled(done()) && wall() < until) { await vi.advanceTimersByTimeAsync(step); await turn() }
}

export async function idle(busy = /req|process/i): Promise<void> {
  for (let quiet = 0; quiet < 10;) { await turn(); quiet = asleep.count || process.getActiveResourcesInfo().some(name => busy.test(name)) ? 0 : quiet + 1 }
}

let until = Infinity
let pump: { reach: number } | undefined
let waits = 0

export const arm = (timeout: number): void => { until = wall() + timeout * 0.9 }

const judge = (last: boolean): void => {
  if (REAL_PROCESS && !last) return
  const found = [...REAL_PROCESS && allowed ? [] : reads, ...waited].sort().join('\n')
  reads.clear()
  waited.clear()
  expect(found, 'this test ran on the real clock; put it on fakeClock()').toBe('')
}

beforeEach(({ task }) => { running = task; arm(task.timeout); if (!REAL_PROCESS) fakeClock(STARTED_MS) })
afterEach(() => {
  until = Infinity
  wallClock.now = real
  running = undefined
  if (!REAL_PROCESS) fakeClock(HELD)
  else if (pump) { pump = undefined; vi.useRealTimers() }
  judge(false)
})
afterAll(() => { judge(true) })

const due = new Map<unknown, number>()

const near = (reach: number): boolean => Math.min(...due.values()) - Date.now() <= reach

export const remaining = (): number => Math.max(1, Math.floor(until - wall()))

const stock = vi.useFakeTimers.bind(vi)

vi.useFakeTimers = config => {
  if (pump) { pump = undefined; vi.useRealTimers() }
  return stock(config)
}

export function fakeClock(reach = Infinity): void {
  stock({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  const { setTimeout: set, clearTimeout: clear } = globalThis
  due.clear()
  globalThis.setTimeout = Object.assign((work: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const after = ms > 0 && ms < 1 ? 1 : ms
    const timer = set(() => { due.delete(timer); work(...args) }, after)
    due.set(timer, Date.now() + after)
    return timer
  }, set)
  globalThis.clearTimeout = Object.assign((timer: Parameters<typeof clear>[0]) => { due.delete(timer); clear(timer) }, clear)
  const mine = pump = { reach }
  void (async () => {
    while (pump === mine) {
      await idle()
      if (pump === mine && !waits && near(reach)) await vi.advanceTimersToNextTimerAsync()
    }
  })()
}

async function jumped<T>(check: () => T | Promise<T>, reach: number): Promise<T> {
  waits++
  try {
    for (;;) {
      await idle()
      try { const got = check(); return got instanceof Promise ? await settled(got) : got } catch (unmet) {
        if (wall() > until) throw unmet
        if (near(reach)) await vi.advanceTimersToNextTimerAsync()
      }
    }
  } finally { waits-- }
}

vi.waitFor = async <T>(check: () => T | Promise<T>): Promise<T> => {
  if (pump) return jumped(check, pump.reach)
  for (let last = wall(); ;) {
    try { return await check() } catch (unmet) {
      if (wall() > until) throw unmet
      await idle(/req/i)
      const spent = Math.floor(wall() - last)
      if (spent > 0 && vi.isFakeTimers()) { last += spent; await vi.advanceTimersByTimeAsync(spent) }
    }
  }
}

export const fakeClockEach = (): void => { beforeEach(() => { fakeClock() }) }

if (!REAL_PROCESS) fakeClock(STARTED_MS)

export const within = <A extends unknown[]>(limit: number, work: (...args: A) => unknown) => async (...args: A): Promise<void> => {
  if (!pump) fakeClock()
  const clock = pump, from = performance.now()
  await work(...args)
  expect(pump === clock && vi.isFakeTimers(), 'the test left the fake clock its limit is read on').toBe(true)
  expect(performance.now() - from).toBeLessThanOrEqual(limit)
}
export async function alive<T>(options: { onUsage?: (tokens: number) => void }, every: number, work: Promise<T>): Promise<T> {
  let over = false
  const beat = (): void => { if (over) return; options.onUsage?.(0); setTimeout(beat, every) }
  beat()
  try { return await work } finally { over = true }
}

type Scripted<D, O extends { onStart?: () => void; onUsage?: (tokens: number) => void }, R> = (deps: D, prompt: string, options?: O) => Promise<R>
export const lively = <D, O extends { onStart?: () => void; onUsage?: (tokens: number) => void }, R>(run: Scripted<D, O, R>, every: number): Scripted<D, O, R> => (deps, prompt, options) => {
  let began: (() => void) | undefined
  const started = new Promise<void>(resolve => { began = resolve })
  const work = run(deps, prompt, { ...options, onStart: () => { options?.onStart?.(); began?.() } } as O)
  return Promise.race([started.then(() => alive(options ?? {}, every, work)), work])
}
