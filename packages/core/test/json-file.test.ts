import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { readJsonFile, writeJsonFile } from '../src/json-file.js'

const folder = () => mkdtemp(resolve('tmp/json-file-'))
const whole = (value: unknown) => value as { step: number; pad: string }

it('overlapping writes to one file land in the order they were asked, and the file is whole JSON at every moment', async () => {
  const file = join(await folder(), 'deep', 'ledger.json')
  const writes = Array.from({ length: 40 }, (_, step) => writeJsonFile(file, { step, pad: 'x'.repeat((40 - step) * 4000) }))
  let settled = false
  const all = Promise.all(writes).then(() => { settled = true })
  let looks = 0
  while (!settled) {
    const text = await readFile(file, 'utf8').catch(() => null)
    if (text !== null) { looks++; expect(() => JSON.parse(text)).not.toThrow() }
  }
  await all
  expect(looks).toBeGreaterThan(0)
  expect(JSON.parse(await readFile(file, 'utf8')).step).toBe(39)
  expect(await readdir(join(file, '..'))).toEqual(['ledger.json'])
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
