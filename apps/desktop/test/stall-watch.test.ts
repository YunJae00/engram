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
  const watch = stallWatch(control, 15_000, 25_000, () => held)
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
