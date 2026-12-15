import { rename } from 'node:fs/promises'
import { sep, win32 } from 'node:path'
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
    await renameWithRetry('scratch', 'target', true)
    expect(move).toHaveBeenCalledExactlyOnceWith('scratch', 'target')
    expect(waited()).toEqual([])
  })

  it.each(['EPERM', 'EACCES', 'EBUSY'])('retries a transient Windows %s without changing paths', async (code) => {
    move.mockRejectedValueOnce(failure(code)).mockRejectedValueOnce(failure(code))
    let release!: () => void
    wait.mockImplementationOnce(() => new Promise<undefined>(done => { release = () => done(undefined) }))
    const result = renameWithRetry('scratch', 'target', true)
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
    await expect(renameWithRetry('scratch', 'target', true)).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(8)
    expect(waited()).toEqual([20, 40, 80, 160, 320, 640, 1280])
  })

  it.each(['ENOENT', 'EXDEV', 'ENOSPC'])('does not retry %s', async (code) => {
    const error = failure(code)
    move.mockRejectedValue(error)
    await expect(renameWithRetry('scratch', 'target', true)).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(1)
    expect(waited()).toEqual([])
  })

  it('does not retry permission errors on a POSIX file system', async () => {
    const error = failure('EPERM')
    move.mockRejectedValue(error)
    await expect(renameWithRetry('scratch', 'target', false)).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(1)
    expect(waited()).toEqual([])
  })

  it.each(['darwin', 'win32', 'linux'] as const)('follows the file system of the machine it runs on, also when a test reports %s as the platform', async (reported) => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: reported })
    const windows = sep === win32.sep
    try {
      move.mockRejectedValueOnce(failure('EBUSY'))
      expect(await renameWithRetry('scratch', 'target').then(() => 'moved', (error: NodeJS.ErrnoException) => error.code)).toBe(windows ? 'moved' : 'EBUSY')
      expect(move).toHaveBeenCalledTimes(windows ? 2 : 1)
    } finally { Object.defineProperty(process, 'platform', real) }
  })

  it.each([null, 'EPERM', new Error('unknown')])('preserves an error without a retryable code: %s', async (error) => {
    move.mockRejectedValue(error)
    await expect(renameWithRetry('scratch', 'target', true)).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(1)
    expect(waited()).toEqual([])
  })

  it('stops when a transient error becomes permanent', async () => {
    const error = failure('ENOENT')
    move.mockRejectedValueOnce(failure('EBUSY')).mockRejectedValue(error)
    await expect(renameWithRetry('scratch', 'target', true)).rejects.toBe(error)
    expect(move).toHaveBeenCalledTimes(2)
    expect(waited()).toEqual([20])
  })

  it('waits on a clock that test fakes never replace, so a fake clock cannot hold a file write', async () => {
    vi.useFakeTimers()
    try {
      const real = await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises')
      wait.mockImplementation(real.setTimeout as typeof sleep)
      move.mockRejectedValueOnce(failure('EBUSY'))
      await renameWithRetry('scratch', 'target', true)
      expect(move).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })
})
