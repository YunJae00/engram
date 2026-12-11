import { readFileSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { renameWithRetry, retryTransient } from './rename-with-retry.js'

const turns = new Map<string, Promise<unknown>>()
const writes = new Map<string, Promise<unknown>>()
const backupOf = (file: string): string => `${file}.bak`

function track(queue: Map<string, Promise<unknown>>, file: string, tail: Promise<unknown>): void {
  queue.set(file, tail)
  void tail.then(() => { if (queue.get(file) === tail) queue.delete(file) })
}

export function readFileInTurn(file: string): Promise<Buffer> {
  const key = resolve(file)
  const next = (writes.get(key) ?? Promise.resolve()).then(() => readFile(file))
  track(turns, key, Promise.all([turns.get(key), next.catch(() => undefined)]))
  return next
}

export function writeJsonFile(file: string, value: unknown, options: { space?: number; mode?: number; backup?: boolean } = {}): Promise<void> {
  const text = JSON.stringify(value, null, options.space)
  const key = resolve(file)
  const next = (turns.get(key) ?? Promise.resolve()).then(async () => {
    const scratch = `${file}.${process.pid}.tmp`
    let placed = false
    try {
      await mkdir(dirname(file), { recursive: true })
      await retryTransient(() => writeFile(scratch, text, options.mode === undefined ? {} : { mode: options.mode }))
      if (options.backup) await renameWithRetry(file, backupOf(file)).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
      await renameWithRetry(scratch, file)
      placed = true
    } finally {
      const clear = retryTransient(() => rm(scratch, { force: true }))
      if (placed) await clear.catch(() => undefined)
      else await clear
    }
  })
  const tail = next.catch(() => undefined)
  track(turns, key, tail)
  track(writes, key, tail)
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
