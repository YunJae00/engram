import { readFileInTurn, writeJsonFile } from './json-file.js'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

export interface RecordFile { records: unknown[]; rest: Record<string, unknown>; broken?: Buffer }

export async function readRecordFile(file: string, field: string): Promise<RecordFile> {
  let bytes: Buffer
  try { bytes = await readFileInTurn(file) } catch (error) {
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
  const key = resolve(file)
  const next = (queues.get(key) ?? Promise.resolve()).then(async () => {
    const stored = await readRecordFile(file, field)
    if (stored.broken) {
      const copy = `${file}.corrupt-${createHash('sha256').update(stored.broken).digest('hex').slice(0, 16)}`
      if (!(await readFile(copy).catch(() => undefined))?.equals(stored.broken)) await writeFile(copy, stored.broken)
    }
    const result = work(stored)
    await mkdir(dirname(file), { recursive: true })
    await writeJsonFile(file, { ...stored.rest, [field]: stored.records }, { space: 2 })
    return result
  })
  queues.set(key, next.catch(() => undefined))
  return next
}
