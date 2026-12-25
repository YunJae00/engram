import { afterEach, expect, it, vi } from 'vitest'
import type { EngramEvent } from '../src/shared/types.js'
import { t } from '../src/renderer/src/i18n.js'

const fake = vi.hoisted(() => ({
  effects: [] as (() => (() => void) | void)[],
  event: undefined as ((event: EngramEvent) => void) | undefined,
  api: {
    vaultReady: vi.fn(async () => false),
    brainFabric: vi.fn(async () => ({ edges: [] })),
    onEvent: vi.fn(),
    eventsWaiting: vi.fn(async () => {}),
  },
}))
vi.mock('react', () => ({ useEffect: (effect: () => (() => void) | void) => { fake.effects.push(effect) } }))
vi.mock('../src/renderer/src/api.js', () => ({ api: fake.api }))
import { useAppEvents } from '../src/renderer/src/lib/useAppEvents.js'

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); fake.effects.length = 0 })

it('coalesces graph refreshes during note bursts and cancels them on unmount', async () => {
  vi.useFakeTimers()
  fake.api.onEvent.mockImplementation((event: (event: EngramEvent) => void) => {
    fake.event = event
    return () => {}
  })
  const options: Parameters<typeof useAppEvents>[0] = {
    absorbResetRef: { current: null }, cardsInboxTimer: { current: null },
    pendingTimer: { current: null }, publishTimer: { current: null },
    latest: { current: { t, showToast: vi.fn() } }, notesRef: { current: new Map() },
    refresh: vi.fn(async () => {}),
    refreshCardsInboxSoon: vi.fn(), refreshPendingSoon: vi.fn(), schedulePublish: vi.fn(),
    setters: {
      absorb: vi.fn(), engines: vi.fn(), enginesDetected: vi.fn(),
      fabric: vi.fn(), filing: vi.fn(), pressAsks: vi.fn(),
      routine: vi.fn(), routineSubmit: vi.fn(), routineWall: vi.fn(), sweepJob: vi.fn(),
      sweepStartedAt: vi.fn(), sweepStatus: vi.fn(), vaultError: vi.fn(), vaultReady: vi.fn(),
    },
  }
  useAppEvents(options)
  const [cleanup] = fake.effects.map(effect => effect()) as [() => void]
  expect(fake.api.eventsWaiting).toHaveBeenCalledOnce()
  expect(fake.api.onEvent.mock.invocationCallOrder[0]).toBeLessThan(fake.api.eventsWaiting.mock.invocationCallOrder[0]!)
  const delta = () => fake.event!({ type: 'notes:delta', upserts: [], removed: [] })
  for (let i = 0; i < 100; i++) delta()
  expect(fake.api.brainFabric).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(200)
  expect(fake.api.brainFabric).toHaveBeenCalledOnce()
  expect(options.setters.fabric).toHaveBeenCalledWith({ edges: [] })
  delta()
  await vi.advanceTimersByTimeAsync(200)
  expect(fake.api.brainFabric).toHaveBeenCalledTimes(2)
  fake.event!({ type: 'engines:changed', engines: [{ id: 'codex', installed: true, loggedIn: true }] })
  const recover = vi.mocked(options.setters.sweepStatus).mock.calls.at(-1)![0] as (status: { kind: string; running: boolean; message?: string }) => unknown
  expect(recover({ kind: 'error', running: false, message: 'No engine available — connect an AI' })).toEqual({ kind: 'idle', running: false })
  const otherError = { kind: 'error', running: false, message: 'Disk is full' }
  expect(recover(otherError)).toBe(otherError)
  const quota = { kind: 'done', running: false, haltReason: 'quota', deferred: 1 }
  expect(recover(quota)).toBe(quota)
  const toast = vi.mocked(options.latest.current.showToast)
  for (const inside of [{ type: 'semantic:error', detail: 'model files are not on this computer' }, { type: 'mcp:autoconnected', targets: ['desk'] }]) fake.event!(inside as never)
  expect(toast).not.toHaveBeenCalled()
  fake.event!({ type: 'routine:logged', routineId: 'r-1', name: 'Friday tidy', outcome: 'done' } as never)
  expect(toast).toHaveBeenCalledOnce()
  delta()
  cleanup()
  await vi.advanceTimersByTimeAsync(200)
  expect(fake.api.brainFabric).toHaveBeenCalledTimes(2)
})
