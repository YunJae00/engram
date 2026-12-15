import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { arm, fakeClock, remaining, ripe, settled, wallClock, within } from './helpers/fake-clock.js'
import { retryTransient } from '../../../packages/core/src/rename-with-retry.js'

afterEach(() => { vi.useRealTimers() })

const slept = (ms: number) => new Promise<boolean>(done => setTimeout(() => done(true), ms))

it('a condition that waits on a faked timeout still settles, and ripe returns without the test clock running out', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  let at = 0
  wallClock.now = () => at += 10
  const from = Date.now()
  expect(await settled(slept(320))).toBe(true)
  expect(Date.now() - from).toBe(320)
  await ripe(() => slept(620), 1_000, 5_000)
  let calls = 0
  await ripe(async () => ++calls > 2 && slept(160), 1_000, 5_000)
  expect(calls).toBe(3)
  expect(Date.now() - from).toBe(3_120)
  expect(at).toBe(1_210)
})

it('the fake clock follows the wall clock while the work is pending, not faster', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  let at = 0, over = (): void => undefined
  const work = new Promise<void>(done => { over = done })
  wallClock.now = () => { at += 7; if (at >= 50) over(); return at }
  const from = Date.now()
  await settled(work)
  expect(Date.now() - from).toBe(at - 7)
})

const nap = (ms: number) => new Promise<void>(done => setTimeout(done, ms))

it('under fakeClock a sleep of an hour comes back at once, and the faked clocks moved by exactly that hour', async () => {
  fakeClock()
  const from = Date.now(), started = performance.now()
  await nap(3_600_000)
  expect(Date.now() - from).toBe(3_600_000)
  expect(performance.now() - started).toBe(3_600_000)
})

it('under fakeClock timers fire in due order and file work takes no time on the clock', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fake-clock-'))
  fakeClock()
  const from = Date.now(), seen: [string, number][] = []
  const work = async (name: string, ms: number): Promise<void> => {
    await nap(ms)
    for (let i = 0; i < 20; i++) { await writeFile(join(dir, name), `${name} ${i}`); await readFile(join(dir, name), 'utf8') }
    seen.push([name, Date.now() - from])
  }
  await Promise.all([work('late', 900), work('early', 300), work('middle', 301)])
  expect(seen).toEqual([['early', 300], ['middle', 301], ['late', 900]])
  await rm(dir, { recursive: true, force: true })
})

it('under fakeClock a wait moves the clock only as far as its check needs', async () => {
  fakeClock()
  const from = Date.now(), rang: number[] = []
  for (const ms of [50, 400, 28_000]) setTimeout(() => rang.push(ms), ms)
  await vi.waitFor(() => expect(rang).toEqual([50, 400]))
  expect(Date.now() - from).toBe(400)
})

it('fakeClock with a reach never jumps a longer gap, so a far deadline stays unfired while near timers run', async () => {
  fakeClock(2_000)
  const rang: number[] = []
  setTimeout(() => rang.push(28_000), 28_000)
  await nap(500)
  await nap(1_500)
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
  for (let turns = 0; turns < 200; turns++) await new Promise(next => setImmediate(next))
  expect(rang).toEqual([])
})

it('under fakeClock a delay of a fraction of a millisecond still takes a millisecond, as on the real clock', async () => {
  fakeClock()
  const from = Date.now()
  await nap(0.25)
  expect(Date.now() - from).toBe(1)
})

it('a test that sets fake timers of its own takes the clock over from fakeClock', async () => {
  fakeClock()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-08T20:40:00.000Z') })
  expect(new Date().toISOString()).toBe('2026-11-08T20:40:00.000Z')
  await new Promise(done => setTimeout(done, 1))
  expect(new Date().toISOString()).toBe('2026-11-08T20:40:00.000Z')
})

it('remaining is what is left of nine tenths of the test timeout, and never less than a millisecond', ({ task }) => {
  let at = 0
  wallClock.now = () => at
  arm(task.timeout)
  expect(remaining()).toBe(4_500)
  at = 1_000.5
  expect(remaining()).toBe(3_499)
  at = 9_000
  expect(remaining()).toBe(1)
}, 5_000)

it('within passes work that ends on its limit of clock time, fails work one millisecond over, and fails work that left the fake clock', async () => {
  await within(1_000, () => nap(1_000))()
  await expect(within(1_000, () => nap(1_001))()).rejects.toThrow('expected 1001 to be less than or equal to 1000')
  await expect(within(1_000, async () => { await nap(400); await nap(601) })()).rejects.toThrow('expected 1001 to be less than or equal to 1000')
  await expect(within(1_000, () => { vi.useRealTimers() })()).rejects.toThrow('left the fake clock')
})

const busyOnce = () => { let tries = 0; return async () => { if (!tries++) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return tries } }

it('the clock stands still while product code waits on the real clock: a far timer does not fire during a file-write retry, awaited or polled', async () => {
  fakeClock()
  let fired = false
  setTimeout(() => { fired = true }, 29_000)
  const from = Date.now()
  expect(await retryTransient(busyOnce(), 'win32')).toBe(2)
  expect([fired, Date.now() - from]).toEqual([false, 0])
  let tries = 0
  void retryTransient(busyOnce(), 'win32').then(count => { tries = count })
  await vi.waitFor(() => expect(tries).toBe(2))
  expect([fired, Date.now() - from]).toEqual([false, 0])
  await vi.waitFor(() => expect(fired).toBe(true))
  expect(Date.now() - from).toBe(29_000)
})
