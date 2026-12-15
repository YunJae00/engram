import { rename } from 'node:fs/promises'
import { sep, win32 } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const RETRY_DELAYS_MS = [20, 40, 80, 160, 320, 640, 1280] as const
const TRANSIENT_WINDOWS_ERRORS = new Set(['EPERM', 'EACCES', 'EBUSY'])
const WINDOWS_FILES = sep === win32.sep

export async function retryTransient<T>(run: () => Promise<T>, windows = WINDOWS_FILES): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      const delay = RETRY_DELAYS_MS[attempt]
      if (!windows || typeof code !== 'string' || !TRANSIENT_WINDOWS_ERRORS.has(code) || delay === undefined) throw error
      await sleep(delay)
    }
  }
}

export const renameWithRetry = (source: string, target: string, windows = WINDOWS_FILES): Promise<void> =>
  retryTransient(() => rename(source, target), windows)
