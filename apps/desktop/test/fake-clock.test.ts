import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fakeClock, remaining, ripe, settled } from './helpers/fake-clock.js'
import { retryTransient } from '../../../packages/core/src/rename-with-retry.js'

afterEach(() => { vi.useRealTimers() })

const slept = (ms: number) => new Promise<boolean>(done => setTimeout(() => done(true), ms))
const realTimeout = globalThis.setTimeout
const realSlept = (ms: number) => new Promise(done => realTimeout(done, ms))

it('a condition that waits on a faked timeout still settles, and ripe returns without the test clock running out', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const started = performance.now()
  expect(await settled(slept(320))).toBe(true)
  await ripe(() => slept(620))
  let calls = 0
  await ripe(async () => ++calls > 2 && slept(160))
  expect(calls).toBe(3)
  expect(performance.now() - started).toBeLessThan(5_000)
})

it('the fake clock follows real time while the work is pending, not faster', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const from = Date.now(), started = performance.now()
  await settled(realSlept(50))
  expect(Date.now() - from).toBeLessThanOrEqual(performance.now() - started + 1)
  expect(Date.now() - from).toBeGreaterThanOrEqual(40)
})

const nap = (ms: number) => new Promise<void>(done => setTimeout(done, ms))

it('under fakeClock a sleep of an hour comes back at once, and the faked clocks moved by exactly that hour', async () => {
  fakeClock()
  const from = Date.now(), started = performance.now()
  await nap(3_600_000)
  expect(Date.now() - from).toBe(3_600_000)
  expect(performance.now() - started).toBe(3_600_000)
})

let leftAt = 0
it('under fakeClock an hour passed in one test stays passed', async () => {
  fakeClock()
  expect(await slept(3_600_000)).toBe(true)
  leftAt = Date.now()
})

it('the next test\'s fakeClock starts where the last one stopped, so a deadline kept from it is not an hour away again', async () => {
  fakeClock()
  expect(Date.now()).toBeGreaterThanOrEqual(leftAt)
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

it('remaining is what is left of nine tenths of the test timeout', () => {
  expect(remaining()).toBeGreaterThan(0)
  expect(remaining()).toBeLessThanOrEqual(4_500)
}, 5_000)

const busyOnce = () => { let tries = 0; return async () => { if (!tries++) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return tries } }

it('the clock stands still while product code waits on the real clock: a far timer does not fire during a file-write retry, awaited or polled', async () => {
  fakeClock()
  let fired = false
  setTimeout(() => { fired = true }, 29_000)
  const from = Date.now()
  expect(await retryTransient(busyOnce(), true)).toBe(2)
  expect([fired, Date.now() - from]).toEqual([false, 0])
  let tries = 0
  void retryTransient(busyOnce(), true).then(count => { tries = count })
  await vi.waitFor(() => expect(tries).toBe(2))
  expect([fired, Date.now() - from]).toEqual([false, 0])
  await vi.waitFor(() => expect(fired).toBe(true))
  expect(Date.now() - from).toBe(29_000)
})
