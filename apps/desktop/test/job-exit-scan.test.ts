import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const DIRS = ['packages/core/src', 'apps/desktop/src/main']
const LEDGER = 'packages/core/src/job-ledger.ts'
const PARTS = new Set(['m', 'member'])
const ASSIGNED = /([A-Za-z_$][\w$]*)[!?]?\.state\s*=(?!=)[^;}\n]*'(?:done|failed|stopped)'/g
const MERGED = /Object\.assign\(\s*([A-Za-z_$][\w$]*)[^\n]*?\bstate:\s*'(?:done|failed|stopped)'/g

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : [])
function offenders(text: string): string[] {
  return [...text.matchAll(ASSIGNED), ...text.matchAll(MERGED)].filter(hit => !PARTS.has(hit[1]!)).map(hit => hit[0].slice(0, 80))
}

it('a task reaches done, failed or stopped only inside the job ledger; everywhere else only a part may be set to an ended state', () => {
  const found = DIRS.flatMap(dir => files(join(ROOT, dir))).flatMap(file => {
    const name = relative(ROOT, file).split('\\').join('/')
    return name === LEDGER ? [] : offenders(readFileSync(file, 'utf8')).map(hit => `${name}: ${hit}`)
  })
  expect(found).toEqual([])
  expect(offenders(readFileSync(join(ROOT, LEDGER), 'utf8'))).toHaveLength(1)
})

it('the scan catches a plain, a conditional and a merged assignment on any receiver that is not a part, and leaves parts and comparisons alone', () => {
  expect(offenders('task.state = \'done\'')).toHaveLength(1)
  expect(offenders('t.state = cancelled ? \'stopped\' : \'failed\'')).toHaveLength(1)
  expect(offenders('job!.state = \'failed\'; logTask(job, x)')).toHaveLength(1)
  expect(offenders('Object.assign(open, { result, state: \'stopped\' })')).toHaveLength(1)
  expect(offenders('x.state=\'done\'')).toHaveLength(1)
  expect(offenders('m.state = \'failed\'; member.state = \'done\'; Object.assign(m, { state: \'failed\' })')).toEqual([])
  expect(offenders('if (t.state === \'done\') t.state = \'waiting\'; const live = t.state !== \'failed\'')).toEqual([])
})
