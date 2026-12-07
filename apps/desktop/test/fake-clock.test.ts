import { afterEach, expect, it, vi } from 'vitest'
import { ripe, settled } from './helpers/fake-clock.js'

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
