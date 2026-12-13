import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OPENINGS_AT_ONCE, QUOTA_TRIES, pacedTools } from '../src/engine/pace.js'
import type { EngineCwd, ToolSessionJob, ToolSessionResult } from '../src/engine/types.js'

const job = (over: Partial<ToolSessionJob> = {}): ToolSessionJob => ({ workdir: '/w' as EngineCwd, system: 's', prompt: 'p', tools: [], maxCalls: 5, ...over })
const busy = (said = 'exceeded retry limit, last status: 429 Too Many Requests', retryAfterMs?: number): ToolSessionResult => ({ answer: '', error: said, errorKind: 'quota', retryAfterMs })
let vendor = 0
const fresh = (): string => `pace-${++vendor}`

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('a rate-limited start waits and tries again until the vendor answers', async () => {
  const starts: number[] = []
  const run = pacedTools(fresh(), async () => { starts.push(Date.now()); return starts.length < 3 ? busy() : { answer: '됐어요.' } })
  const done = run(job())
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await done).toEqual({ answer: '됐어요.' })
  expect(starts.length).toBe(3)
  expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(2_000)
  expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(4_000)
})

it('honours the vendor\'s recorded wait regardless of its wording', async () => {
  const starts: number[] = []
  const run = pacedTools(fresh(), async () => { starts.push(Date.now()); return starts.length === 1 ? busy('all good', 7_000) : { answer: 'ok' } })
  const done = run(job())
  await vi.advanceTimersByTimeAsync(8_000)
  expect(await done).toEqual({ answer: 'ok' })
  expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(7_000)
})

it('stops trying after the last try, or when the named wait is too long, and passes the error on', async () => {
  let calls = 0
  const tired = pacedTools(fresh(), async () => { calls++; return busy() })
  const out = tired(job())
  await vi.advanceTimersByTimeAsync(60_000)
  expect((await out).error).toMatch(/429/)
  expect(calls).toBe(QUOTA_TRIES)
  let once = 0
  const long = pacedTools(fresh(), async () => { once++; return busy('usage limit reached', 3_600_000) })
  expect((await long(job())).error).toMatch(/usage limit/)
  expect(once).toBe(1)
})

it('never repeats a session that already used a tool or spoke, and never retries other errors', async () => {
  let calls = 0
  const tool = { name: 'open_page', description: 'd', argsSchema: {}, run: async () => 'page' }
  const acted = pacedTools(fresh(), async one => { calls++; await one.tools[0]!.run({}); return busy() })
  expect((await acted(job({ tools: [tool] }))).error).toMatch(/429/)
  expect(calls).toBe(1)
  const spoke = pacedTools(fresh(), async one => { calls++; one.onToken?.('지금 볼게요.'); return busy() })
  expect((await spoke(job())).error).toMatch(/429/)
  expect(calls).toBe(2)
  const other = pacedTools(fresh(), async () => { calls++; return { answer: '', error: 'the session ended' } })
  expect((await other(job())).error).toBe('the session ended')
  expect(calls).toBe(3)
})

it('parts started together open a few at a time, and a rate limit on one holds back the rest', async () => {
  const name = fresh()
  let opening = 0, most = 0, limited = false
  const starts: number[] = []
  const run = pacedTools(name, async one => {
    starts.push(Date.now())
    most = Math.max(most, ++opening)
    await new Promise(go => setTimeout(go, 500))
    opening--
    if (!limited) { limited = true; return busy() }
    one.onResponseStart?.()
    await new Promise(go => setTimeout(go, 1_000))
    return { answer: 'part' }
  })
  const all = Promise.all(Array.from({ length: 5 }, () => run(job())))
  await vi.advanceTimersByTimeAsync(30_000)
  expect((await all).map(one => one.answer)).toEqual(['part', 'part', 'part', 'part', 'part'])
  expect(most).toBeLessThanOrEqual(OPENINGS_AT_ONCE)
  expect(starts.slice(OPENINGS_AT_ONCE).every(at => at >= 2_000)).toBe(true)
})

it('a stop while waiting ends at once without starting the session', async () => {
  const stop = new AbortController()
  let calls = 0
  const run = pacedTools(fresh(), async () => { calls++; return busy() })
  const out = run(job({ signal: stop.signal }))
  await vi.advanceTimersByTimeAsync(100)
  stop.abort()
  await vi.advanceTimersByTimeAsync(0)
  expect(await out).toEqual({ answer: '', error: 'canceled' })
  expect(calls).toBe(1)
})
