import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SCANNED = ['apps/desktop/src/main', 'packages/core/src']
const ROW_FIELD = String.raw`(?:[{,]\s*|^\s*(?:const\s+|let\s+)?)(?:message|text|goal|what|title)\s*[:=](?!=)`
const MODEL_ONLY = /\bquiet: true\b/

const files = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(`${dir}/${entry.name}`) : /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [`${dir}/${entry.name}`] : [])

const declared = (chunk: string): string | undefined => /^(?:export\s+)?(?:async\s+)?(?:function\s+|const\s+|let\s+)(\w+)/.exec(chunk)?.[1]

function fencing(sources: Map<string, string>): Set<string> {
  const names = new Set(['outside', 'delivered'])
  for (let grew = true; grew;) {
    grew = false
    for (const text of sources.values()) for (const chunk of text.split(/\n(?=\S)/)) {
      const name = declared(chunk)
      if (name && !names.has(name) && [...names].some(one => new RegExp(`\\b${one}\\(`).test(chunk.slice(chunk.indexOf(name) + name.length)))) { names.add(name); grew = true }
    }
  }
  return names
}

function fencedRows(read: (file: string) => string = file => readFileSync(join(ROOT, file), 'utf8')): string[] {
  const sources = new Map(SCANNED.flatMap(files).map(file => [file, read(file)]))
  const names = [...fencing(sources)].join('|')
  const into = new RegExp(`${ROW_FIELD}[^,;]*\\b(?:${names})\\(|\\b(?:appendBotTurn|keepTurn|addNotice)\\(.*\\b(?:${names})\\(`)
  return [...sources].flatMap(([file, text]) => text.split('\n').flatMap((line, at) => into.test(line) && !MODEL_ONLY.test(line) ? [`${file}:${at + 1}`] : []))
}

it('nothing wrapped for the model is put into a stored or shown row: message, text, goal, notice or turn', () => {
  expect(fencedRows()).toEqual([])
})

it('a planted row built from a wrapped value is caught, directly or through a helper that wraps', () => {
  const planted = (file: string) => file.endsWith('main/standing.ts')
    ? 'function listing(items) {\n  return outside(items.join(), "files")\n}\nconst run = { goal: `${task.goal} ${listing(items)}` }'
    : file.endsWith('core/src/bots.ts') ? 'await appendBotTurn(paths, id, { role: "user", text: outside(said, "mail") })' : ''
  expect(fencedRows(planted)).toEqual(['apps/desktop/src/main/standing.ts:4', 'packages/core/src/bots.ts:1'])
})
