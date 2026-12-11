import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { beforeEach, expect, it, vi } from 'vitest'
import { readFileInTurn, readJsonFile, writeJsonFile } from '../src/json-file.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile), rename: vi.fn(actual.rename), writeFile: vi.fn(actual.writeFile), rm: vi.fn(actual.rm) }
})
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }))
vi.mock('../src/rename-with-retry.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/rename-with-retry.js')>()
  return {
    retryTransient: <T>(run: () => Promise<T>) => actual.retryTransient(run, 'win32'),
    renameWithRetry: (source: string, target: string) => actual.renameWithRetry(source, target, 'win32'),
  }
})

const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
const move = vi.mocked(rename)
const put = vi.mocked(writeFile)
const drop = vi.mocked(rm)
const load = vi.mocked(readFile)
const wait = vi.mocked(sleep)
const LOCKS = ['EPERM', 'EBUSY', 'EACCES'] as const
const locked = (code: string) => Object.assign(new Error(code), { code })
const waited = () => wait.mock.calls.map(([ms]) => ms)

beforeEach(() => {
  move.mockReset().mockImplementation(actualFs.rename)
  put.mockReset().mockImplementation(actualFs.writeFile)
  drop.mockReset().mockImplementation(actualFs.rm)
  load.mockReset().mockImplementation(actualFs.readFile)
  wait.mockReset().mockResolvedValue(undefined)
})

const folder = () => mkdtemp(resolve('tmp/json-file-'))
const whole = (value: unknown) => value as { step: number; pad: string }

it.each(LOCKS)('a friends.json rename that lands keeps the new file when Windows then refuses to delete the temp with %s', async (code) => {
  const file = join(await folder(), 'friends.json')
  await writeJsonFile(file, { friends: [{ id: 'a' }] })
  drop.mockRejectedValue(locked(code))
  await writeJsonFile(file, { friends: [{ id: 'a' }, { id: 'b' }] })
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ friends: [{ id: 'a' }, { id: 'b' }] })
  expect(waited()).toEqual([20, 40, 80, 160, 320, 640, 1280])
})

it('overlapping writes to one file land in the order they were asked through a lock that refuses each rename three times, and the file is whole JSON after every one', async () => {
  const file = join(await folder(), 'deep', 'ledger.json')
  const landed: number[] = []
  let tries = 0
  move.mockImplementation(async (source, target) => {
    const turn = tries++
    if (turn % 4 < 3) throw locked(LOCKS[turn % 3]!)
    await actualFs.rename(source, target)
    landed.push(whole(JSON.parse(await readFile(file, 'utf8'))).step)
  })
  await Promise.all(Array.from({ length: 40 }, (_, step) => writeJsonFile(file, { step, pad: 'x'.repeat((40 - step) * 4000) })))
  expect(landed).toEqual(Array.from({ length: 40 }, (_, step) => step))
  expect(move).toHaveBeenCalledTimes(160)
  expect(waited()).toEqual(Array.from({ length: 40 }, () => [20, 40, 80]).flat())
  expect(await readdir(join(file, '..'))).toEqual(['ledger.json'])
})

it.each(LOCKS)('a rename refused with %s on every attempt fails that one write after eight tries, keeps the file, leaves no temp file, and the writes queued behind it land', async (code) => {
  const file = join(await folder(), 'ledger.json')
  await writeJsonFile(file, { step: 1 })
  const error = locked(code)
  let tries = 0
  move.mockImplementation(async (source, target) => {
    if (tries++ < 8) throw error
    await actualFs.rename(source, target)
  })
  drop.mockRejectedValueOnce(locked('EBUSY'))
  const refused = writeJsonFile(file, { step: 2 })
  const behind = writeJsonFile(file, { step: 3 })
  await expect(refused).rejects.toBe(error)
  expect(tries).toBe(8)
  expect(waited()).toEqual([20, 40, 80, 160, 320, 640, 1280, 20])
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ step: 1 })
  await behind
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ step: 3 })
  expect(await readdir(join(file, '..'))).toEqual(['ledger.json'])
})

it('a temp file that cannot be opened at first is tried again, and one that never opens fails only its own write', async () => {
  const file = join(await folder(), 'ledger.json')
  put.mockRejectedValueOnce(locked('EBUSY')).mockRejectedValueOnce(locked('EPERM'))
  await writeJsonFile(file, { step: 1 })
  expect(waited()).toEqual([20, 40])
  const error = locked('EACCES')
  put.mockRejectedValue(error)
  const refused = writeJsonFile(file, { step: 2 })
  await expect(refused).rejects.toBe(error)
  expect(put).toHaveBeenCalledTimes(3 + 8)
  put.mockImplementation(actualFs.writeFile)
  await writeJsonFile(file, { step: 3 })
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ step: 3 })
  expect(await readdir(join(file, '..'))).toEqual(['ledger.json'])
})

it('a file with a kept copy is still read as the state before when the new one cannot be moved into place', async () => {
  const file = join(await folder(), 'ledger.json')
  await writeJsonFile(file, { step: 1 }, { backup: true })
  move.mockImplementation(async (source, target) => {
    if (target === file) throw locked('EPERM')
    await actualFs.rename(source, target)
  })
  await expect(writeJsonFile(file, { step: 2 }, { backup: true })).rejects.toThrow('EPERM')
  expect(readJsonFile(file, value => whole(value).step)).toBe(1)
  move.mockImplementation(actualFs.rename)
  await writeJsonFile(file, { step: 3 }, { backup: true })
  expect(readJsonFile(file, value => whole(value).step)).toBe(3)
})

it('a write that fails leaves the file as it was and does not block the next write', async () => {
  const file = join(await folder(), 'ledger.json')
  await writeJsonFile(file, { step: 1 })
  const loop: Record<string, unknown> = {}
  loop['self'] = loop
  expect(() => writeJsonFile(file, loop)).toThrow()
  await expect(writeJsonFile(join(file, 'under-a-file.json'), { step: 2 })).rejects.toThrow()
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ step: 1 })
  await writeJsonFile(file, { step: 3 })
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ step: 3 })
})

it('a kept file that turns unreadable or loses its shape is read from the state before it, never as nothing', async () => {
  const file = join(await folder(), 'ledger.json')
  const read = () => readJsonFile(file, value => typeof whole(value)?.step === 'number' ? whole(value).step : undefined)
  expect(read()).toBeUndefined()
  await writeJsonFile(file, { step: 1 }, { backup: true })
  await writeJsonFile(file, { step: 2 }, { backup: true })
  expect(read()).toBe(2)
  await writeFile(file, '{"step": 2')
  expect(read()).toBe(1)
  await writeFile(file, '[]')
  expect(read()).toBe(1)
  await writeJsonFile(file, { step: 3 }, { backup: true })
  expect(read()).toBe(3)
})

it('a file written without a backup leaves no earlier copy beside it', async () => {
  const file = join(await folder(), 'sign-ins.json')
  await writeJsonFile(file, { key: 'old' }, { mode: 0o600 })
  await writeJsonFile(file, { key: 'new' }, { mode: 0o600 })
  expect(await readdir(join(file, '..'))).toEqual(['sign-ins.json'])
})

it('a read of a file asked while its write is still being moved into place waits for that move and gets the new bytes, so the file is never open while it is replaced', async () => {
  const file = join(await folder(), 'book.json')
  await writeJsonFile(file, { step: 0 })
  let release!: () => void, started!: () => void
  const held = new Promise<void>(done => { release = done })
  const moving = new Promise<void>(done => { started = done })
  move.mockImplementationOnce(async (source, target) => { started(); await held; await actualFs.rename(source, target) })
  const writing = writeJsonFile(file, { step: 1 })
  let seen: unknown
  const reading = readFileInTurn(file).then(bytes => { seen = JSON.parse(bytes.toString('utf8')) })
  await moving
  await actualFs.readFile(file)
  expect(seen).toBeUndefined()
  release()
  await Promise.all([writing, reading])
  expect(seen).toEqual({ step: 1 })
})

it('reads of one file run side by side, and a write asked while a read is open waits for that read before it replaces the file', async () => {
  const file = join(await folder(), 'ledger.json')
  await writeJsonFile(file, { step: 0 })
  let release!: () => void, opened!: () => void
  const held = new Promise<void>(done => { release = done })
  const open = new Promise<void>(done => { opened = done })
  load.mockImplementationOnce(async (...args) => { opened(); await held; return actualFs.readFile(...(args as Parameters<typeof actualFs.readFile>)) })
  const slow = readFileInTurn(file)
  await open
  expect(JSON.parse((await readFileInTurn(file)).toString('utf8'))).toEqual({ step: 0 })
  move.mockClear()
  const writing = writeJsonFile(file, { step: 1 })
  await actualFs.readFile(file)
  expect(move).not.toHaveBeenCalled()
  release()
  await Promise.all([slow, writing])
  expect(JSON.parse((await readFileInTurn(file)).toString('utf8'))).toEqual({ step: 1 })
})

it('a read of the same file spelled another way still waits for the write being moved into place', async () => {
  const dir = await folder()
  const file = join(dir, 'book.json')
  await writeJsonFile(file, { step: 0 })
  let release!: () => void, started!: () => void
  const held = new Promise<void>(done => { release = done })
  const moving = new Promise<void>(done => { started = done })
  move.mockImplementationOnce(async (source, target) => { started(); await held; await actualFs.rename(source, target) })
  const writing = writeJsonFile(join(dir, 'sub', '..', 'book.json'), { step: 1 })
  let seen: unknown
  const reading = readFileInTurn(file).then(bytes => { seen = JSON.parse(bytes.toString('utf8')) })
  await moving
  await actualFs.readFile(file)
  expect(seen).toBeUndefined()
  release()
  await Promise.all([writing, reading])
  expect(seen).toEqual({ step: 1 })
})
