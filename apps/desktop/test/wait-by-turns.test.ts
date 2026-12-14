import { afterEach, expect, it, vi } from 'vitest'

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

it('vi.waitFor fails with the unmet check itself once nine tenths of the test timeout are spent', async () => {
  await expect(vi.waitFor(() => { throw new Error('never held') })).rejects.toThrow('never held')
}, 20_000)

it('under a fake clock vi.waitFor moves that clock no faster than real time, so a faked wait the check depends on still ends', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const from = Date.now()
  let rang = false
  setTimeout(() => { rang = true }, 30)
  await vi.waitFor(() => expect(rang).toBe(true))
  expect(Date.now() - from).toBeGreaterThanOrEqual(30)
  expect(Date.now() - from).toBeLessThan(5_000)
})
