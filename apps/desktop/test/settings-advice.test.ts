import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '../../..')
const SCANNED = ['apps/desktop/src/main', 'packages/core/src']
const PINNED_GATE = ['apps/desktop/src/main/desktop-opt-in.ts']
const ITEM = /\b(theme|appearance|shortcuts?|AI|sign[- ]in|reset|version|updates?)\b/i
const LITERAL = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g

const files = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [join(dir, entry.name)] : [])

export function settingsAdvice(source: string): string[] {
  return [...source.matchAll(LITERAL)].map(match => match[0]).flatMap(literal =>
    literal.split(/(?<=[.!?;])\s+/).filter(sentence => /(?<!System )\bSettings\b/.test(sentence) && !ITEM.test(sentence)))
}

it('a sentence that sends the reader to Settings names one of the five things Settings still holds', () => {
  expect(settingsAdvice(`throw new Error('Turn the clipboard bridge on in Settings first.')`)).toEqual([`'Turn the clipboard bridge on in Settings first.'`])
  expect(settingsAdvice(`return "Calendar access is paused in Settings. Ask again."`)).toEqual([`"Calendar access is paused in Settings.`])
  expect(settingsAdvice('const a = `Pick a darker theme in Settings.`, b = \'Sign in to an AI in Settings.\', c = \'Allow it in System Settings → Privacy.\'')).toEqual([])
  expect(settingsAdvice(`import { loadSettings } from './settings.js'; type AppSettings = {}`)).toEqual([])
})

it('no tool result, description or error in the main process or core points at a Settings switch that does not exist', () => {
  const found = SCANNED.flatMap(files).filter(file => !PINNED_GATE.includes(file.split('\\').join('/'))).flatMap(file =>
    settingsAdvice(readFileSync(join(ROOT, file), 'utf8')).map(sentence => `${relative(ROOT, join(ROOT, file))}: ${sentence}`))
  expect(found).toEqual([])
})
