import { afterEach, beforeEach, vi } from 'vitest'

const immediate = setImmediate
const wall = performance.now.bind(performance)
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
  for (let quiet = 0; quiet < 10;) { await turn(); quiet = process.getActiveResourcesInfo().some(name => busy.test(name)) ? 0 : quiet + 1 }
}

let until = Infinity
let pump: { reach: number } | undefined
let waits = 0

beforeEach(({ task }) => { until = wall() + task.timeout * 0.9 })
afterEach(() => {
  until = Infinity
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
