import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { REPO } from './helpers/repo.js'
import { clockedTests } from '../../../scripts/clocked-tests.mjs'
import config from '../../../vitest.config.js'

const tests = (): [string, string][] => execFileSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8' }).split('\0')
  .filter(file => /(^|\/)(test|e2e)\/.*\.(ts|mts|mjs)$|\.test\.(ts|mts|mjs)$/.test(file)).map(file => [file, readFileSync(join(REPO, file), 'utf8')])

it('a test reaches the pinned vendor runtime outside the repo only through the one helper that skips it when absent', () => {
  expect(tests().filter(([file, text]) => text.includes('local-testers') && file !== 'apps/desktop/test/helpers/pinned-runtime.ts' && file !== 'apps/desktop/test/machine-independent.test.ts').map(([file]) => file)).toEqual([])
})

it('a time bound on a pinned vendor runtime goes through runtimeMs, so a slow CI machine gets its allowance and the factory Mac keeps the tight bound', () => {
  expect(tests().filter(([, text]) => text.includes('/pinned-runtime.js') && /toBeLessThan(OrEqual)?\(\s*[\d_.]+\s*\)/.test(text)).map(([file]) => file)).toEqual([])
})

it('no test turns a file URL into a path with .pathname, which breaks on a drive letter', () => {
  expect(tests().filter(([, text]) => /import\.meta\.url\)?\.pathname|\.pathname\b.*import\.meta\.url/.test(text)).map(([file]) => file)).toEqual([])
})

it('the unit project leaves out every clocked test and the timing project runs exactly them', () => {
  const projects = (config.test?.projects ?? []) as { test: { name: string; include: string[]; exclude?: string[] } }[]
  const [unit, timing] = ['unit', 'timing'].map(name => projects.find(project => project.test.name === name)!.test)
  const all = clockedTests()
  expect(all).toEqual(expect.arrayContaining(['apps/desktop/test/stack19-merge.test.ts', 'apps/desktop/test/c16a-lead.test.ts', 'apps/desktop/test/runner.test.ts', 'apps/desktop/test/friend-ask.test.ts']))
  expect(timing!.include).toEqual(all)
  expect(all.filter(file => !unit!.exclude!.includes(file))).toEqual([])
})
