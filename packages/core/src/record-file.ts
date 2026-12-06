import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { renameWithRetry } from './rename-with-retry.js'

export interface RecordFile { records: unknown[]; rest: Record<string, unknown>; broken?: Buffer }

export async function readRecordFile(file: string, field: string): Promise<RecordFile> {
  let bytes: Buffer
  try { bytes = await readFile(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { records: [], rest: {} }
    throw error
  }
  try {
    const { [field]: records, ...rest } = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
    if (Array.isArray(records)) return { records, rest }
  } catch {}
  return { records: [], rest: {}, broken: bytes }
}

const queues = new Map<string, Promise<unknown>>()

export function changeRecordFile<T>(file: string, field: string, work: (stored: RecordFile) => T): Promise<T> {
  const next = (queues.get(file) ?? Promise.resolve()).then(async () => {
    const stored = await readRecordFile(file, field)
    if (stored.broken) {
      const copy = `${file}.corrupt-${createHash('sha256').update(stored.broken).digest('hex').slice(0, 16)}`
      if (!(await readFile(copy).catch(() => undefined))?.equals(stored.broken)) await writeFile(copy, stored.broken)
    }
    const result = work(stored)
    await mkdir(dirname(file), { recursive: true })
    const scratch = `${file}.${process.pid}.tmp`
    await writeFile(scratch, JSON.stringify({ ...stored.rest, [field]: stored.records }, null, 2))
    await renameWithRetry(scratch, file)
    return result
  })
  queues.set(file, next.catch(() => undefined))
  return next
}
