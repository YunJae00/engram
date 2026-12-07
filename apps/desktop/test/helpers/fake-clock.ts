import { vi } from 'vitest'

const turn = () => new Promise(next => setImmediate(next))

export async function settled<T>(work: T | PromiseLike<T>): Promise<Awaited<T>> {
  let over = false
  const out = Promise.resolve(work).finally(() => { over = true })
  for (let last = performance.now(); !over;) {
    await turn()
    const spent = Math.floor(performance.now() - last)
    if (spent > 0) { last += spent; await vi.advanceTimersByTimeAsync(spent) }
  }
  return out
}

export async function ripe(done: () => boolean | Promise<boolean>, step = 1_000, bound = 10_000): Promise<void> {
  const until = performance.now() + bound
  while (!await settled(done()) && performance.now() < until) { await vi.advanceTimersByTimeAsync(step); await turn() }
}
