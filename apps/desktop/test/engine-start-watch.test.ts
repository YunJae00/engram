import { afterEach, expect, it, vi } from 'vitest'
import { runBot, type Engine, type EngineJobInput, type ToolSessionJob } from 'core'
import { stallWatch } from '../src/main/stall-watch.js'

afterEach(() => vi.useRealTimers())

it.each(['guided', 'open'] as const)('%s waits for observed engine activity before changing watchdog phases', async path => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const watch = stallWatch(controller, { start: 25_000, silence: 25_000 }, () => false)
  let starts = 0
  const engine = {
    id: 'mock',
    detect: async () => ({ installed: true, loggedIn: true }),
    async *run(job: EngineJobInput) {
      job.onStart?.()
      await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
      yield { type: 'result' as const, text: '' }
    },
    async runTools(job: ToolSessionJob) {
      job.onStart?.()
      await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
      return { answer: '' }
    },
  } as Engine
  const attempt = () => runBot({ engine, workdir: '/tmp' as EngineJobInput['workdir'], tools: [] }, '군산 항구 배편', {
    guided: path === 'guided', signal: controller.signal,
    onStart: () => { starts++; watch.started() }, onProgress: () => watch.progressed(),
  }).catch(() => undefined)
  watch.dispatched()
  const pending = attempt()
  await vi.advanceTimersByTimeAsync(24_999)
  expect(starts).toBe(1)
  expect(controller.signal.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(watch.reason()).toBe('stalled')
  await pending
  watch.release()
})

it.each(['guided', 'open'] as const)('%s applies the stall window from its first observed activity', async path => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const watch = stallWatch(controller, { start: 25_000, silence: 25_000 }, () => false)
  let starts = 0
  const engine = {
    id: 'mock',
    detect: async () => ({ installed: true, loggedIn: true }),
    async *run(job: EngineJobInput) {
      job.onStart?.()
      await new Promise<void>(resolve => setTimeout(resolve, 5_000))
      yield { type: 'token' as const, text: '찾았어요' }
      await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
    },
    async runTools(job: ToolSessionJob) {
      job.onStart?.()
      await new Promise<void>(resolve => setTimeout(resolve, 5_000))
      job.onResponseStart?.()
      await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
      return { answer: '' }
    },
  } as Engine
  watch.dispatched()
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

it.each([['guided', 'startup'], ['guided', 'first event'], ['open', 'startup'], ['open', 'first event']] as const)('%s keeps a slow %s alive until the engine emits', async (path, phase) => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const watch = stallWatch(controller, { start: 25_000, silence: 25_000 }, () => false)
  let starts = 0, aborts = 0
  controller.signal.addEventListener('abort', () => { aborts++ })
  const engine = {
    id: 'mock', detect: async () => ({ installed: true, loggedIn: true }),
    async *run(job: EngineJobInput) {
      if (phase === 'startup') await new Promise<void>(resolve => setTimeout(resolve, 20_000))
      job.onStart?.()
      if (phase === 'first event') await new Promise<void>(resolve => setTimeout(resolve, 20_000))
      yield { type: 'result' as const, text: JSON.stringify({ tool: 'answer', args: { text: '안내를 확인했어요.' } }) }
    },
    async runTools(job: ToolSessionJob) {
      if (phase === 'startup') await new Promise<void>(resolve => setTimeout(resolve, 20_000))
      job.onStart?.()
      if (phase === 'first event') await new Promise<void>(resolve => setTimeout(resolve, 20_000))
      job.onResponseStart?.()
      return { answer: '안내를 확인했어요.' }
    },
  } as Engine
  watch.dispatched()
  const pending = runBot({ engine, workdir: '/tmp' as EngineJobInput['workdir'], tools: [] }, '울진항 안내', {
    guided: path === 'guided', signal: controller.signal,
    onStart: () => { starts++; watch.started() }, onProgress: () => watch.progressed(),
  }).catch(() => undefined)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(starts).toBeGreaterThanOrEqual(1)
  expect(watch.reason()).toBeUndefined()
  expect(aborts).toBe(0)
  await pending
  expect(aborts).toBe(0)
  watch.release()
})
