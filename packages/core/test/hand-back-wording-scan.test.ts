import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SCANNED = ['packages/core/src', 'apps/desktop/src']
const VALIDATION = 'packages/core/src/team-hire-tools.ts'
const RULES: [string, RegExp][] = [
  ['reads a result by its words', /\.result\??\.(?:startsWith|endsWith|includes|match)\(/],
  ['reads a failure from words', /(?:startsWith|endsWith|includes|match|test)\(\s*['"`/]\^?Failed|\/\^?Failed\b/],
  ['counts words', /\.split\(\/\\s\+\/\)\.length\s*<=?/],
]

const files = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(`${dir}/${entry.name}`) : /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [`${dir}/${entry.name}`] : [])

function wordingChecks(read: (file: string) => string): string[] {
  return SCANNED.flatMap(files).flatMap(file => read(file).split('\n').flatMap((line, at) => [
    ...RULES.filter(([, rule]) => rule.test(line)).map(([what]) => `${file}:${at + 1} ${what}`),
    ...(file !== VALIDATION && /\bwrittenIn\(/.test(line) ? [`${file}:${at + 1} checks a language outside hand_back`] : []),
  ]))
}

const source = (file: string): string => readFileSync(join(ROOT, file), 'utf8')

it('what a part handed back is decided from its recorded state and end, and a language rule lives only in the hand_back tool', () => {
  expect(wordingChecks(source)).toEqual([])
})

it('a planted wording check on a result, a failure prefix, a word count or a language test elsewhere is caught', () => {
  const planted: Record<string, string> = {
    'packages/core/src/sent-record.ts': "  return m.result?.startsWith('Sorry') ? '' : text",
    'apps/desktop/src/main/room-jobs.ts': "  if (/^Failed/.test(text)) return",
    'packages/core/src/task-proposal.ts': "const short = (text: string) => text.split(/\\s+/).length <= 3",
    'packages/core/src/job-ledger.ts': "  if (!writtenIn(text, 'Korean')) return",
  }
  expect(wordingChecks(file => planted[file] ?? source(file))).toEqual([
    'packages/core/src/job-ledger.ts:1 checks a language outside hand_back',
    'packages/core/src/sent-record.ts:1 reads a result by its words',
    'packages/core/src/task-proposal.ts:1 counts words',
    'apps/desktop/src/main/room-jobs.ts:1 reads a failure from words',
  ])
})
