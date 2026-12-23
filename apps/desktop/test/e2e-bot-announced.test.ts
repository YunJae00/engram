import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const unheard = (text: string): boolean => text.split(/^\}/m).some(block => {
  const opened = block.search(/electron\.launch\(|listWindow\(/)
  const made = opened < 0 ? -1 : block.indexOf('createBot(', opened)
  const row = made < 0 ? -1 : block.indexOf('list-row-', made)
  return row >= 0 && !/bots:changed|\.reload\(\)/.test(block.slice(made, row))
})

test('a spec that makes a bot behind the running app tells the app before it looks for the row: the list never reads the disk by itself', () => {
  const dir = new URL('../e2e/', import.meta.url)
  expect(readdirSync(dir).filter(name => name.endsWith('.ts')).filter(name => unheard(readFileSync(new URL(name, dir), 'utf8')))).toEqual([])
})

test('the rule takes an event, a reload and a bot made before the launch', () => {
  const launch = 'app = await electron.launch({})\n', make = 'const bot = await createBot(paths, {})\n', row = 'page.getByTestId(`list-row-${bot.id}`)\n'
  expect(unheard(launch + make + row)).toBe(true)
  expect(unheard(`const page = await listWindow(app)\n${make}${row}`)).toBe(true)
  expect(unheard(`${launch}${make}await sendEngramEvent(app, { type: 'bots:changed' })\n${row}`)).toBe(false)
  expect(unheard(`${launch}${make}await page.reload()\n${row}`)).toBe(false)
  expect(unheard(make + launch + row)).toBe(false)
})
