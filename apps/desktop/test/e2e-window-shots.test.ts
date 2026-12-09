import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { windowPng } from '../e2e/navigation.js'

const E2E = fileURLToPath(new URL('../e2e/', import.meta.url))

it('no window spec captures through the page: a never-shown window may produce no frame for it', async () => {
  const direct: string[] = []
  for (const name of await readdir(E2E)) if (/\.(ts|mjs)$/.test(name) && (await readFile(E2E + name, 'utf8')).includes('.screenshot(')) direct.push(name)
  expect(direct).toEqual([])
})

it('captures one element as its own box of the window that holds it', async () => {
  const box = { x: 12, y: 40, width: 300, height: 88 }
  const evaluate = vi.fn<(...call: unknown[]) => Promise<string>>(async () => Buffer.from('png').toString('base64'))
  const page = { url: () => 'file:///index.html#room/a' }
  const element = { page: () => page, evaluate: async () => box }
  expect((await windowPng({ evaluate } as never, element as never)).toString()).toBe('png')
  expect(evaluate.mock.calls[0]![1]).toEqual([page.url(), box])
  await windowPng({ evaluate } as never, page as never)
  expect(evaluate.mock.calls[1]![1]).toEqual([page.url(), undefined])
})
