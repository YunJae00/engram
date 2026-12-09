import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const E2E = fileURLToPath(new URL('../e2e/', import.meta.url))
const specs = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? specs(join(dir, entry.name)) : /\.(ts|mjs)$/.test(entry.name) ? [join(dir, entry.name)] : [])
const answers = (source: string) => /ENGRAM_ENGINE'?\]?\s*[:=]\s*'mock'/.test(source)
const racing = (source: string) => !answers(source) ? [] : source.split('\n').filter(line => line.includes('engram.botCreate(') || (source.includes('list-new-bot') && line.includes('bot-empty') && !line.includes('toHaveCount(0)')))

it('a spec whose app can answer makes its bots on disk, and never expects a bot made from the + menu to keep an empty room, because a bot made in the app says hello', () => {
  expect(specs(E2E).flatMap(file => racing(readFileSync(file, 'utf8')).map(line => `${file}: ${line.trim()}`))).toEqual([])
})

it('the rule reads a spec the way it is written', () => {
  const made = "env: { ENGRAM_ENGINE: 'mock' }\nconst id = await list.evaluate(() => window.engram.botCreate({ name: 'Parcel desk' }))"
  const menu = "process.env['ENGRAM_ENGINE'] = 'mock'\nawait list.getByTestId('list-new-bot').click()\nawait expect(room.getByTestId('bot-empty')).toBeVisible()"
  expect(racing(made)).toHaveLength(1)
  expect(racing(menu)).toHaveLength(1)
  expect(racing(menu.replace('toBeVisible()', 'toHaveCount(0)'))).toEqual([])
  expect(racing(made.replace("'mock'", "'none'"))).toEqual([])
})
