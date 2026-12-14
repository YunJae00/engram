import { afterEach, expect, it, vi } from 'vitest'
import { arm, wallClock } from './helpers/fake-clock.js'

afterEach(() => { vi.useRealTimers() })

it('vi.waitFor rechecks by turns of the loop, not by the clock, and hands back what the check returned', async () => {
  let turns = 0, seen = 0
  const spin = () => { turns++; if (seen < 40) setImmediate(spin) }
  setImmediate(spin)
  expect(await vi.waitFor(() => { if (++seen < 40) throw new Error('not yet'); return 'held' })).toBe('held')
  expect(seen).toBe(40)
  expect(turns).toBeGreaterThanOrEqual(39)
})

it('vi.waitFor keeps checking past the thirty checks the stock one-second wait would give up within', async () => {
  let seen = 0
  await vi.waitFor(() => { if (++seen < 5_000) throw new Error('not yet') })
  expect(seen).toBe(5_000)
})

it('vi.waitFor fails with the unmet check itself once nine tenths of the test timeout are spent', async ({ task }) => {
  const spent = task.timeout * 0.9
  let at = 0, seen = 0
  wallClock.now = () => at
  arm(task.timeout)
  await expect(vi.waitFor(() => {
    if (++seen === 20) at = spent
    if (seen === 40) at = spent + 1
    throw new Error('never held')
  })).rejects.toThrow('never held')
  expect(seen).toBe(40)
}, 300)

it('under a fake clock vi.waitFor moves that clock exactly as far as the wall clock moved, so a faked wait the check depends on still ends', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  let at = 0, seen = 0
  wallClock.now = () => at
  const from = Date.now()
  let rang = false
  setTimeout(() => { rang = true }, 30)
  await vi.waitFor(() => { seen++; at++; expect(rang).toBe(true) })
  expect(seen).toBe(31)
  expect(Date.now() - from).toBe(30)
})
