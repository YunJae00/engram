import { beforeEach, expect, it, vi } from 'vitest'
import { changeRecordFile, readRecordFile } from '../src/record-file.js'
import { writeJsonFile } from '../src/json-file.js'

const disk = new Map<string, string>()
const open = new Map<string, number>()
const refusals: string[] = []
let gate: Promise<void> | undefined

const missing = (path: string) => Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' })

vi.mock('node:fs/promises', () => ({
  mkdir: async () => undefined,
  rm: async (path: string) => { disk.delete(path) },
  writeFile: async (path: string, text: string | Buffer) => { disk.set(path, String(text)) },
  readFile: async (path: string) => {
    open.set(path, (open.get(path) ?? 0) + 1)
    try {
      const held = gate
      gate = undefined
      await held
      const text = disk.get(path)
      if (text === undefined) throw missing(path)
      return Buffer.from(text)
    } finally { open.set(path, open.get(path)! - 1) }
  },
  rename: async (from: string, to: string) => {
    if (open.get(to)) { refusals.push(to); throw Object.assign(new Error(`EPERM rename ${from} -> ${to}`), { code: 'EPERM' }) }
    const text = disk.get(from)
    if (text === undefined) throw missing(from)
    disk.set(to, text)
    disk.delete(from)
  },
}))
vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }))
vi.mock('../src/rename-with-retry.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/rename-with-retry.js')>()
  return {
    retryTransient: <T>(run: () => Promise<T>) => actual.retryTransient(run, 'win32'),
    renameWithRetry: (source: string, target: string) => actual.renameWithRetry(source, target, 'win32'),
  }
})

const FILE = '/vault/.engram/friends.json'
const drain = async () => { for (let tick = 0; tick < 2_000; tick++) await Promise.resolve() }

beforeEach(() => { disk.clear(); open.clear(); refusals.length = 0; gate = undefined })

it('a change waits for a read of the same file that is still open, so the rename never meets an open handle as Windows refuses it', async () => {
  await writeJsonFile(FILE, { friends: [{ id: 'a' }], ranges: ['10.0.0.0/8'] }, { space: 2 })
  let release!: () => void
  gate = new Promise(done => { release = done })
  const reading = readRecordFile(FILE, 'friends')
  const changing = changeRecordFile(FILE, 'friends', stored => { stored.records.push({ id: 'b' }) })
  const early = await Promise.race([changing.then(() => 'changed', (error: NodeJS.ErrnoException) => error.code), drain().then(() => 'waiting')])
  expect(early).toBe('waiting')
  release()
  expect((await reading).records).toEqual([{ id: 'a' }])
  await changing
  expect(refusals).toEqual([])
  expect(JSON.parse(disk.get(FILE)!)).toEqual({ ranges: ['10.0.0.0/8'], friends: [{ id: 'a' }, { id: 'b' }] })
})

it('forty changes racing forty reads of one file, all land with no refused rename and no lost record', async () => {
  await writeJsonFile(FILE, { entries: [] })
  const work = Array.from({ length: 40 }, (_, index) => [
    changeRecordFile(FILE, 'entries', stored => { stored.records.push(index) }),
    readRecordFile(FILE, 'entries'),
  ]).flat()
  await Promise.all(work)
  expect(refusals).toEqual([])
  expect(JSON.parse(disk.get(FILE)!).entries).toEqual(Array.from({ length: 40 }, (_, index) => index))
  expect([...disk.keys()]).toEqual([FILE])
})
