import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'

const spawnSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawnSync }))

const E2E = fileURLToPath(new URL('../e2e/', import.meta.url))
const platform = process.platform

afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }); spawnSync.mockReset(); vi.useRealTimers() })

it('a test app that will not quit is ended with every process it started, so on Windows no child keeps the worker alive', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const { closeTestApp } = await import('../e2e/navigation.js')
  vi.useFakeTimers()
  const kill = vi.fn()
  const child = { pid: 4321, exitCode: null, signalCode: null, once: vi.fn(), kill }
  const app = { process: () => child, close: () => new Promise(() => undefined), evaluate: () => Promise.resolve() }
  const closed = closeTestApp(app as never).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(45000)
  expect(await closed).toMatch(/did not shut down/)
  expect(spawnSync).toHaveBeenCalledWith('taskkill', ['/pid', '4321', '/T', '/F'], expect.objectContaining({ windowsHide: true }))
  expect(kill).toHaveBeenCalledWith('SIGKILL')
})

it('no spec ends a test app by killing only its main process', async () => {
  const bare: string[] = []
  for (const name of await readdir(E2E)) if (/\.(ts|mjs)$/.test(name) && /\.process\(\)\.kill\(/.test(await readFile(E2E + name, 'utf8'))) bare.push(name)
  expect(bare).toEqual([])
})
