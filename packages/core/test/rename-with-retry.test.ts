import { rename } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renameWithRetry } from '../src/rename-with-retry.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

vi.mock('node:fs/promises', () => ({ rename: vi.fn() }))
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }))

const move = vi.mocked(rename)
const wait = vi.mocked(sleep)
const failure = (code: string) => Object.assign(new Error(code), { code })
const waited = () => wait.mock.calls.map(([ms]) => ms)

beforeEach(() => {
  move.mockReset().mockResolvedValue(undefined)
  wait.mockReset().mockResolvedValue(undefined)
})

describe('atomic rename retries', () => {
  it('returns immediately when the first rename succeeds', async () => {
    await renameWithRetry('scratch', 'target', 'win32')
    expect(move).toHaveBeenCalledExactlyOnceWith('scratch', 'target')
    expect(waited()).toEqual([])
  })

  it.each(['EPERM', 'EACCES', 'EBUSY'])('retries a transient Windows %s without changing paths', async (code) => {
    move.mockRejectedValueOnce(failure(code)).mockRejectedValueOnce(failure(code))
    let release!: () => void
    wait.mockImplementationOnce(() => new Promise<undefined>(done => { release = () => done(undefined) }))
    const result = renameWithRetry('scratch', 'target', 'win32')
    await vi.waitFor(() => expect(waited()).toEqual([20]))
    expect(move).toHaveBeenCalledTimes(1)
    release()
    await result
    expect(move.mock.calls).toEqual(Array.from({ length: 3 }, () => ['scratch', 'target']))
    expect(waited()).toEqual([20, 40])
  })

  it('stops after eight attempts and propagates the final permission error', async () => {
    const error = failure('EPERM')
    move.mockRejectedValue(error)
    await expect(renameWithRetry('scratch', 'target', 'win32')).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(8)
    expect(waited()).toEqual([20, 40, 80, 160, 320, 640, 1280])
  })

  it.each(['ENOENT', 'EXDEV', 'ENOSPC'])('does not retry %s', async (code) => {
    const error = failure(code)
    move.mockRejectedValue(error)
    await expect(renameWithRetry('scratch', 'target', 'win32')).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(1)
    expect(waited()).toEqual([])
  })

  it.each(['linux', 'darwin'] as const)('does not retry permission errors on %s', async (platform) => {
    const error = failure('EPERM')
    move.mockRejectedValue(error)
    await expect(renameWithRetry('scratch', 'target', platform)).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(1)
    expect(waited()).toEqual([])
  })

  it.each([null, 'EPERM', new Error('unknown')])('preserves an error without a retryable code: %s', async (error) => {
    move.mockRejectedValue(error)
    await expect(renameWithRetry('scratch', 'target', 'win32')).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(1)
    expect(waited()).toEqual([])
  })

  it('stops when a transient error becomes permanent', async () => {
    const error = failure('ENOENT')
    move.mockRejectedValueOnce(failure('EBUSY')).mockRejectedValue(error)
    await expect(renameWithRetry('scratch', 'target', 'win32')).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(2)
    expect(waited()).toEqual([20])
  })

  it('waits on a clock that test fakes never replace, so a fake clock cannot hold a file write', async () => {
    vi.useFakeTimers()
    try {
      const real = await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises')
      wait.mockImplementation(() => real.setTimeout(0) as ReturnType<typeof sleep>)
      move.mockRejectedValueOnce(failure('EBUSY'))
      await renameWithRetry('scratch', 'target', 'win32')
      expect(move).toHaveBeenCalledTimes(2)
      expect(waited()).toEqual([20])
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
})
