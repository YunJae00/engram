import { readFileSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { renameWithRetry, retryTransient } from './rename-with-retry.js'

const queues = new Map<string, Promise<unknown>>()
const backupOf = (file: string): string => `${file}.bak`

export function writeJsonFile(file: string, value: unknown, options: { space?: number; mode?: number; backup?: boolean } = {}): Promise<void> {
  const text = JSON.stringify(value, null, options.space)
  const next = (queues.get(file) ?? Promise.resolve()).then(async () => {
    const scratch = `${file}.${process.pid}.tmp`
    try {
      await mkdir(dirname(file), { recursive: true })
      await retryTransient(() => writeFile(scratch, text, options.mode === undefined ? {} : { mode: options.mode }))
      if (options.backup) await renameWithRetry(file, backupOf(file)).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
      await renameWithRetry(scratch, file)
    } finally { await retryTransient(() => rm(scratch, { force: true })) }
  })
  const tail = next.catch(() => undefined)
  queues.set(file, tail)
  void tail.then(() => { if (queues.get(file) === tail) queues.delete(file) })
  return next
}

export function readJsonFile<T>(file: string, read: (value: unknown) => T | undefined): T | undefined {
  for (const one of [file, backupOf(file)]) {
    try {
      const value = read(JSON.parse(readFileSync(one, 'utf8')))
      if (value !== undefined) return value
    } catch {
    }
  }
  return undefined
}
