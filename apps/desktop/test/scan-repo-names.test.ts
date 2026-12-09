import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { REPO } from './helpers/repo.js'

const TESTS = join(REPO, 'apps/desktop/test')
const OWN_WALK = /isDirectory\(\)\s*\?\s*\w+\(join\(/
const FINDING = /\$\{\w+\}:\$\{\w+ \+ 1\}/
const REPO_PATH = /['`](?:apps|packages)\/[\w./-]+['`]/

function osNamedScans(files: Record<string, string>): string[] {
  return Object.entries(files).filter(([, text]) => OWN_WALK.test(text) && FINDING.test(text) && REPO_PATH.test(text) && !text.includes('./helpers/repo.js')).map(([file]) => file)
}

it('a scan that reports files by repo path names them through the shared repo helper, so the names read the same on every system', () => {
  const live = Object.fromEntries(readdirSync(TESTS).filter(file => file.endsWith('.test.ts')).map(file => [file, readFileSync(join(TESTS, file), 'utf8')]))
  expect(osNamedScans(live)).toEqual([])
})

it('a hand-walked scan that checks repo paths is caught, while one using the helper or naming no repo path is not', () => {
  const walk = "const all = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? all(join(dir, e.name)) : [join(dir, e.name)])\n"
  const report = 'const hits = all(SRC).map(file => `${file}:${n + 1}`)\n'
  expect(osNamedScans({
    'own.test.ts': walk + report + "const KEEP = 'packages/core/src/store.ts'",
    'helped.test.ts': "import { repoName } from './helpers/repo.js'\n" + walk + report + "const KEEP = 'apps/desktop/src/main/x.ts'",
    'local.test.ts': walk + report + "expect(hits).toEqual(['a.ts:1'])",
  })).toEqual(['own.test.ts'])
})
