import { afterEach, beforeEach, expect, vi } from 'vitest'

type Sleep = typeof import('node:timers/promises').setTimeout
const asleep = vi.hoisted(() => ({ count: 0 }))
vi.mock('node:timers/promises', async original => {
  const real = await original<typeof import('node:timers/promises')>()
  return { ...real, setTimeout: ((...args: Parameters<Sleep>) => { if (args[2]?.signal) return real.setTimeout(...args); asleep.count++; return real.setTimeout(...args).finally(() => { asleep.count-- }) }) as Sleep }
})

const immediate = setImmediate
const real = performance.now.bind(performance)
export const wallClock = { now: real }
const wall = (): number => wallClock.now()
const turn = () => new Promise(next => immediate(next))

export async function settled<T>(work: T | PromiseLike<T>): Promise<Awaited<T>> {
  let over = false
  const out = Promise.resolve(work).finally(() => { over = true })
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

beforeEach(({ task }) => { arm(task.timeout) })
afterEach(() => {
  until = Infinity
  wallClock.now = real
  if (pump) { pump = undefined; vi.useRealTimers() }
})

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
      try { return await check() } catch (unmet) {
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
