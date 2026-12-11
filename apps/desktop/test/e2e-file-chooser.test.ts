import { readdir, readFile } from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { chooseFile } from '../e2e/navigation.js'

const E2E = fileURLToPath(new URL('../e2e/', import.meta.url))

it('no spec waits for a file chooser once: a one-time wait turns the picker hook on without waiting, so a quick open can show the real dialog', async () => {
  const once: string[] = []
  for (const name of await readdir(E2E)) if (/\.(ts|mjs)$/.test(name) && /waitForEvent\(\s*['"]filechooser/.test(await readFile(E2E + name, 'utf8'))) once.push(name)
  expect(once).toEqual([])
})

it('keeps one file chooser listener per page, settles it before opening, and hands each open to its own call', async () => {
  const page = Object.assign(new EventEmitter(), { evaluate: async () => { steps.push('settled') } })
  const steps: string[] = []
  const first = await chooseFile(page as never, async () => { steps.push('open'); page.emit('filechooser', 'one') })
  const second = await chooseFile(page as never, async () => { steps.push('open'); page.emit('filechooser', 'two') })
  expect([first, second]).toEqual(['one', 'two'])
  expect(steps).toEqual(['settled', 'open', 'settled', 'open'])
  expect(page.listenerCount('filechooser')).toBe(1)
})
