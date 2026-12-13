import { afterEach, expect, it, vi } from 'vitest'
import { runBot, type Engine, type EngineJobInput, type ToolSessionJob } from 'core'
import { stallWatch } from '../src/main/stall-watch.js'

afterEach(() => vi.useRealTimers())

it.each(['guided', 'open'] as const)('%s waits for observed engine activity before changing watchdog phases', async path => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const watch = stallWatch(controller, 15_000, 25_000, () => false)
  let starts = 0
  const engine = {
    id: 'mock',
    detect: async () => ({ installed: true, loggedIn: true }),
    async *run(job: EngineJobInput) {
      await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
      yield { type: 'result' as const, text: '' }
    },
    async runTools(job: ToolSessionJob) {
      await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
      return { answer: '' }
    },
  } as Engine
  const attempt = () => runBot({ engine, workdir: '/tmp' as EngineJobInput['workdir'], tools: [] }, '군산 항구 배편', {
    guided: path === 'guided', signal: controller.signal,
    onStart: () => { starts++; watch.started() }, onProgress: () => watch.progressed(),
  }).catch(() => undefined)
  const pending = attempt()
  await vi.advanceTimersByTimeAsync(14_999)
  expect(starts).toBe(0)
  expect(controller.signal.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(watch.reason()).toBe('never-started')
  await pending
  watch.release()
})

it.each(['guided', 'open'] as const)('%s applies the stall window from its first observed activity', async path => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const watch = stallWatch(controller, 15_000, 25_000, () => false)
  let starts = 0
  const engine = {
    id: 'mock',
    detect: async () => ({ installed: true, loggedIn: true }),
    async *run(job: EngineJobInput) {
      await new Promise<void>(resolve => setTimeout(resolve, 5_000))
      yield { type: 'token' as const, text: '찾았어요' }
      await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
    },
    async runTools(job: ToolSessionJob) {
      await new Promise<void>(resolve => setTimeout(resolve, 5_000))
      job.onResponseStart?.()
      await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
      return { answer: '' }
    },
  } as Engine
  const pending = runBot({ engine, workdir: '/tmp' as EngineJobInput['workdir'], tools: [] }, '통영항 막배', {
    guided: path === 'guided', signal: controller.signal,
    onStart: () => { starts++; watch.started() }, onProgress: () => watch.progressed(),
  }).catch(() => undefined)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(starts).toBe(1)
  await vi.advanceTimersByTimeAsync(24_999)
  expect(controller.signal.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(watch.reason()).toBe('stalled')
  await pending
  watch.release()
})
