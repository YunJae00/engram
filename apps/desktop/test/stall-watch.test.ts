import { afterEach, expect, it, vi } from 'vitest'
import { stallWatch } from '../src/main/stall-watch.js'

afterEach(() => vi.useRealTimers())

it.each([
  { name: 'no hold', actions: [] as [number, 'hold' | 'answer' | 'progress' | 'stop'][], abortAt: 25_000 },
  { name: 'hold longer than the window', actions: [[5_000, 'hold'], [35_000, 'answer']] as [number, 'hold' | 'answer' | 'progress' | 'stop'][], abortAt: 60_050 },
  { name: 'answer one second before the deadline', actions: [[1_000, 'hold'], [24_000, 'answer']] as [number, 'hold' | 'answer' | 'progress' | 'stop'][], abortAt: 49_050 },
  { name: 'repeated holds', actions: [[2_000, 'hold'], [10_000, 'answer'], [20_000, 'hold'], [40_000, 'answer']] as [number, 'hold' | 'answer' | 'progress' | 'stop'][], abortAt: 65_050 },
  { name: 'progress mid-window', actions: [[12_000, 'progress']] as [number, 'hold' | 'answer' | 'progress' | 'stop'][], abortAt: 37_000 },
  { name: 'stop request', actions: [[10_000, 'stop']] as [number, 'hold' | 'answer' | 'progress' | 'stop'][], abortAt: undefined },
])('watches active time: $name', async ({ actions, abortAt }) => {
  vi.useFakeTimers()
  const control = new AbortController()
  let held = false
  const watch = stallWatch(control, { start: 15_000, silence: 25_000 }, () => held)
  watch.dispatched()
  watch.started()
  watch.progressed()
  let now = 0
  for (const [at, action] of actions) {
    await vi.advanceTimersByTimeAsync(at - now)
    now = at
    if (action === 'hold') held = true
    if (action === 'answer') held = false
    if (action === 'progress') watch.progressed()
    if (action === 'stop') control.abort()
  }
  if (abortAt !== undefined) {
    await vi.advanceTimersByTimeAsync(abortAt - now - 50)
    expect(control.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(50)
    expect(control.signal.aborted).toBe(true)
    expect(watch.reason()).toBe('stalled')
  } else {
    await vi.advanceTimersByTimeAsync(30_000)
    expect(watch.reason()).toBeUndefined()
  }
  watch.release()
})

it.each([
  { path: [] as const, phase: 'idle', limit: 15_000, reason: 'never-started' },
  { path: ['dispatched'] as const, phase: 'dispatching', limit: 15_000, reason: 'never-started' },
  { path: ['dispatched', 'started'] as const, phase: 'started', limit: 25_000, reason: 'stalled' },
  { path: ['dispatched', 'started', 'progressed'] as const, phase: 'progressing', limit: 25_000, reason: 'stalled' },
])('arms $phase and aborts once at its own limit', async ({ path, phase, limit, reason }) => {
  vi.useFakeTimers()
  const control = new AbortController()
  let aborts = 0
  control.signal.addEventListener('abort', () => { aborts++ })
  const watch = stallWatch(control, { start: 15_000, silence: 25_000 }, () => false)
  for (const event of path) watch[event]()
  expect(watch.phase()).toBe(phase)
  expect(watch.armed()).toBe(true)
  await vi.advanceTimersByTimeAsync(limit - 1)
  expect(aborts).toBe(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(aborts).toBe(1)
  expect(watch.reason()).toBe(reason)
  expect(watch.phase()).toBe('aborted')
  expect(watch.armed()).toBe(false)
  await vi.advanceTimersByTimeAsync(limit)
  expect(aborts).toBe(1)
  watch.release()
})

it('rearms on every activity and disarms both terminal phases', async () => {
  vi.useFakeTimers()
  const control = new AbortController()
  const watch = stallWatch(control, { start: 15_000, silence: 25_000 }, () => false)
  watch.dispatched()
  await vi.advanceTimersByTimeAsync(10_000)
  watch.started()
  for (let i = 0; i < 4; i++) {
    await vi.advanceTimersByTimeAsync(20_000)
    watch.progressed()
    expect(watch.armed()).toBe(true)
    expect(control.signal.aborted).toBe(false)
  }
  await vi.advanceTimersByTimeAsync(24_999)
  expect(control.signal.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(watch.reason()).toBe('stalled')
  const finished = stallWatch(new AbortController(), { start: 15_000, silence: 25_000 }, () => false)
  finished.dispatched()
  finished.release()
  expect(finished.phase()).toBe('finished')
  expect(finished.armed()).toBe(false)
})

it('ignores events outside their phase and resumes from a hold with one timer', async () => {
  vi.useFakeTimers()
  let held = false
  const control = new AbortController()
  const watch = stallWatch(control, { start: 15_000, silence: 25_000 }, () => held)
  watch.progressed()
  watch.started()
  expect(watch.phase()).toBe('idle')
  held = true
  watch.sync()
  expect(watch.armed()).toBe(false)
  await vi.advanceTimersByTimeAsync(50_000)
  expect(control.signal.aborted).toBe(false)
  held = false
  watch.sync()
  expect(watch.armed()).toBe(true)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(watch.reason()).toBe('never-started')
})

it('covers every phase and event with exactly the timer owned by the resulting phase', async () => {
  vi.useFakeTimers()
  const paths = {
    idle: [] as const,
    dispatching: ['dispatched'] as const,
    started: ['dispatched', 'started'] as const,
    progressing: ['dispatched', 'started', 'progressed'] as const,
    finished: ['dispatched', 'started', 'release'] as const,
    aborted: ['dispatched', 'started', 'abort'] as const,
  }
  const next = {
    idle: { dispatched: 'dispatching', started: 'idle', progressed: 'idle', release: 'finished', abort: 'aborted' },
    dispatching: { dispatched: 'dispatching', started: 'started', progressed: 'progressing', release: 'finished', abort: 'aborted' },
    started: { dispatched: 'dispatching', started: 'started', progressed: 'progressing', release: 'finished', abort: 'aborted' },
    progressing: { dispatched: 'dispatching', started: 'progressing', progressed: 'progressing', release: 'finished', abort: 'aborted' },
    finished: { dispatched: 'finished', started: 'finished', progressed: 'finished', release: 'finished', abort: 'finished' },
    aborted: { dispatched: 'aborted', started: 'aborted', progressed: 'aborted', release: 'aborted', abort: 'aborted' },
  } as const
  for (const phase of Object.keys(paths) as (keyof typeof paths)[]) for (const event of Object.keys(next[phase]) as (keyof typeof next.idle)[]) {
    const control = new AbortController()
    const watch = stallWatch(control, { start: 15_000, silence: 25_000 }, () => false)
    for (const step of paths[phase]) { if (step === 'abort') control.abort(); else watch[step]() }
    if (event === 'abort') control.abort()
    else watch[event]()
    const expected = next[phase][event]
    expect(watch.phase(), `${phase} + ${event}`).toBe(expected)
    const live = expected !== 'finished' && expected !== 'aborted'
    expect(watch.armed(), `${phase} + ${event}`).toBe(live)
    if (live) {
      const limit = expected === 'idle' || expected === 'dispatching' ? 15_000 : 25_000
      await vi.advanceTimersByTimeAsync(limit - 1)
      expect(control.signal.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(control.signal.aborted).toBe(true)
    } else {
      await vi.advanceTimersByTimeAsync(30_000)
      expect(watch.armed()).toBe(false)
    }
    watch.release()
  }
})

it('starts a fresh start window for a later engine call', async () => {
  vi.useFakeTimers()
  const control = new AbortController()
  const watch = stallWatch(control, { start: 15_000, silence: 25_000 }, () => false)
  watch.dispatched()
  watch.started()
  watch.progressed()
  await vi.advanceTimersByTimeAsync(20_000)
  watch.dispatched()
  expect(watch.phase()).toBe('dispatching')
  await vi.advanceTimersByTimeAsync(14_999)
  expect(control.signal.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(watch.reason()).toBe('never-started')
})
