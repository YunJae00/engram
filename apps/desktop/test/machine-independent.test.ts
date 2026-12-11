import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { REPO } from './helpers/repo.js'
import { realProcessTests } from '../../../scripts/clocked-tests.mjs'
import config from '../../../vitest.config.js'

const tests = (): [string, string][] => execFileSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8' }).split('\0')
  .filter(file => /(^|\/)(test|e2e)\/.*\.(ts|mts|mjs)$|\.test\.(ts|mts|mjs)$/.test(file) && file !== 'apps/desktop/test/machine-independent.test.ts').map(file => [file, readFileSync(join(REPO, file), 'utf8')])

it('a test reaches the pinned vendor runtime outside the repo only through the one helper that skips it when absent', () => {
  expect(tests().filter(([file, text]) => text.includes('local-testers') && file !== 'apps/desktop/test/helpers/pinned-runtime.ts').map(([file]) => file)).toEqual([])
})

it('a time bound on a pinned vendor runtime goes through runtimeMs, so a slow CI machine gets its allowance and the factory Mac keeps the tight bound', () => {
  expect(tests().filter(([, text]) => text.includes('/pinned-runtime.js') && /toBeLessThan(OrEqual)?\(\s*[\d_.]+\s*\)/.test(text)).map(([file]) => file)).toEqual([])
})

it('a test that starts a real process bounds its elapsed clock time through runtimeMs, never a raw number', () => {
  const starts = /from '(node:child_process|[./]+\/src\/main\/process-client\.js|[./]+\/src\/engine\/spawn\.js|\.\/helpers\/pinned-runtime\.js)'/
  const raw = /expect\(\s*(performance|Date)\.now\(\)\s*-[^;]*?\)\s*\.toBeLessThan(OrEqual)?\(\s*[\d_.]+\s*\)/
  expect(tests().filter(([, text]) => starts.test(text) && raw.test(text)).map(([file]) => file)).toEqual([])
  expect(raw.test('expect(performance.now() - started).toBeLessThanOrEqual(500)')).toBe(true)
  expect(raw.test('expect(Date.now() - at, \'gone\').toBeLessThan(1_500)')).toBe(true)
  expect(raw.test('expect(performance.now() - started).toBeLessThanOrEqual(runtimeMs(500))')).toBe(false)
  expect(raw.test('expect(text.length).toBeLessThan(500)')).toBe(false)
})

it('no test times ending or listing a runtime\'s commands on the wall clock; that is host process listing, and ending keeps its own deadline and says false past it', () => {
  const timed = /const (\w+) = (?:performance|Date)\.now\(\)(?:(?!\bit\()[\s\S])*?\.(?:endCommands|recordBaseline)\((?:(?!\bit\()[\s\S])*?(?:performance|Date)\.now\(\)\s*-\s*\1\b/
  expect(tests().filter(([, text]) => timed.test(text)).map(([file]) => file)).toEqual([])
  expect(timed.test('const began = Date.now()\nawait client.recordBaseline()\nexpect(Date.now() - began).toBeLessThan(runtimeMs(900))')).toBe(true)
  expect(timed.test('const began = performance.now()\nawait send()\nexpect(performance.now() - began).toBeLessThan(runtimeMs(900))\nawait client.endCommands()')).toBe(false)
})

it('no test turns a file URL into a path with .pathname, which breaks on a drive letter', () => {
  expect(tests().filter(([, text]) => /import\.meta\.url\)?\.pathname|\.pathname\b.*import\.meta\.url/.test(text)).map(([file]) => file)).toEqual([])
})

it('no test names a file by cutting its root folder off the front or splitting it at a folder name, which keeps the system separator; repoName gives the same name on every system', () => {
  const cut = /\.slice\(\s*[\w.]+\.length\s*\)|\.split\(\s*(['"`])(?=[^'"`]*\w)[^'"`]*\/[^'"`]*\1\s*\)/
  expect(tests().filter(([, text]) => /\breaddirSync\b/.test(text) && cut.test(text)).map(([file]) => file)).toEqual([])
  expect(cut.test('files(ROOT).map(path => path.slice(ROOT.length))')).toBe(true)
  expect(cut.test("walked.map(path => path.split('/lib/').at(-1))")).toBe(true)
  expect(cut.test('found.map(name => name.split("pkg/").pop())')).toBe(true)
  expect(cut.test("name.split('/').slice(0, -1)")).toBe(false)
  expect(cut.test('list.slice(0, 4)')).toBe(false)
})

it('the unit project leaves out every test that starts a real process, and the timing project runs exactly those, with no retry and the same fake clock set up', () => {
  const projects = (config.test?.projects ?? []) as { test: { name: string; include: string[]; exclude?: string[]; retry?: number; setupFiles?: string[] } }[]
  const [unit, timing] = ['unit', 'timing'].map(name => projects.find(project => project.test.name === name)!.test)
  const all = realProcessTests()
  expect(all).toEqual(expect.arrayContaining(['apps/desktop/test/runner-engine.test.ts', 'apps/desktop/test/process-client.test.ts', 'apps/desktop/test/runtime-boundary.test.ts', 'packages/core/test/spawn-lifecycle.test.ts']))
  expect(all).not.toEqual(expect.arrayContaining(['apps/desktop/test/c13a-runner.test.ts']))
  expect(timing!.include).toEqual(all)
  expect(all.filter(file => !unit!.exclude!.includes(file))).toEqual([])
  expect(timing!.retry).toBeUndefined()
  expect([unit!.setupFiles, timing!.setupFiles]).toEqual([['apps/desktop/test/helpers/fake-clock.ts'], ['apps/desktop/test/helpers/fake-clock.ts']])
})

it('a fake model step that takes a mid-work message holds its step open on that message, never on a fixed sleep the message has to beat', () => {
  const sleepsFirst = (text: string): boolean => [...text.matchAll(/onSteerable\?\.\(async[^\n]*(?:return true|=> true\))/g)].some(taken => /^await new Promise\(\s*\w+\s*=>\s*setTimeout/.test(text.slice(taken.index).match(/\bawait (?!call\()[^\n]*/)?.[0] ?? ''))
  expect(tests().filter(([, text]) => sleepsFirst(text)).map(([file]) => file)).toEqual([])
  expect(sleepsFirst("job.onSteerable?.(async () => true)\nawait call('assign', {})\nawait new Promise(resolve => setTimeout(resolve, 120))")).toBe(true)
  expect(sleepsFirst("const heard = new Promise<void>(go => job.onSteerable?.(async () => { go(); return true }))\nawait call('assign', {})\nawait heard\nawait new Promise(resolve => setTimeout(resolve, 400))")).toBe(false)
  expect(sleepsFirst("job.onSteerable?.(async () => false)\nawait new Promise(resolve => setTimeout(resolve, 120))")).toBe(false)
})
