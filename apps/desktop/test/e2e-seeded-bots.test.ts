import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

test('a spec that makes bots in the vault before the app starts writes the bot list the app keeps', () => {
  const dir = new URL('../e2e/', import.meta.url)
  const lost = readdirSync(dir).filter(name => name.endsWith('.spec.ts')).filter(name => {
    const text = readFileSync(new URL(name, dir), 'utf8')
    const made = text.indexOf('await createBot('), launched = text.indexOf('electron.launch(')
    return made >= 0 && made < launched && !text.includes('resetBotsToV2(') && !text.includes('version: 2')
  })
  expect(lost).toEqual([])
})
