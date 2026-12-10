import { onPath, replaceJsonFile } from './json-file.js'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

export interface RecordFile { records: unknown[]; rest: Record<string, unknown>; broken?: Buffer }

async function readNow(file: string, field: string): Promise<RecordFile> {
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

export const readRecordFile = (file: string, field: string): Promise<RecordFile> => onPath(file, () => readNow(file, field))

export function changeRecordFile<T>(file: string, field: string, work: (stored: RecordFile) => T): Promise<T> {
  return onPath(file, async () => {
    const stored = await readNow(file, field)
    if (stored.broken) {
      const copy = `${file}.corrupt-${createHash('sha256').update(stored.broken).digest('hex').slice(0, 16)}`
      if (!(await readFile(copy).catch(() => undefined))?.equals(stored.broken)) await writeFile(copy, stored.broken)
    }
    const result = work(stored)
    await replaceJsonFile(file, JSON.stringify({ ...stored.rest, [field]: stored.records }, null, 2))
    return result
  })
}
