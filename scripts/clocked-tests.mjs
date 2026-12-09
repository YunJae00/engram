import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const TEST_FILE = /^(packages\/[^/]+\/(src|test)\/.*\.test\.ts|apps\/desktop\/test\/.*\.test\.ts|orchestration\/.*\.test\.mjs)$/

const FAKE_CLOCK = /\b(useFakeTimers|fakeClock|fakeClockEach)\s*\(/

const THE_CLOCK = /\bvi\s*\.\s*useFakeTimers\s*=/

const PROCESS = /(?:\bfrom|\bimport\s*\(|\brequire\s*\()\s*['"](?:node:)?(child_process|worker_threads|http|https|net)['"]/g

const NOW = '(?:Date|performance)\\.now\\s*\\(\\s*\\)'

const TIMERS_PROMISES = /(\bfrom|\bimport\s*\(|\brequire\s*\()\s*['"](node:)?timers\/promises['"]/

const ANYWHERE = [
  ['polls with expect.poll', /\bexpect\s*\.\s*poll\s*\(/],
  ['polls with vi.waitUntil', /\bvi\s*\.\s*waitUntil\s*\(/],
]

const WALL_WAITS = [
  ['polls with setInterval', /\bsetInterval\s*\(/],
  ['passes setTimeout on as a value', /(?<!typeof\s+|[.\w])setTimeout\b(?!\s*[(:]|\s+as\b)|\.setTimeout\b(?!\s*\()/],
  ['hands product code a wall deadline', /\b(timeout|deadline|settle)Ms\s*:\s*[1-9]/],
]

const WALL_READINGS = [
  ['measures elapsed wall time', new RegExp(`${NOW}\\s*-\\s*(?![A-Z][A-Z0-9_]*\\b)[A-Za-z_$]`)],
  ['compares against the wall clock', new RegExp(`[\\w)\\]]\\s*[<>]=?\\s*${NOW}|${NOW}\\s*[<>]=?\\s*[\\w(]`)],
]

const SLOW_MACHINE_BOUND = /\bruntimeMs\s*\(/

const FIXED_TIMEOUT = ['kills real work at a fixed wall timeout', /\btimeout\s*:\s*[1-9]/]

function* callArgs(text, name) {
  for (const match of text.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))) {
    const args = ['']
    let depth = 0, quote
    for (let i = match.index + match[0].length; i < text.length; i++) {
      const c = text[i]
      if (quote) { if (c === '\\') { i++; continue } if (c === quote) quote = undefined; continue }
      if ('\'"`'.includes(c)) { quote = c; continue }
      if ('([{'.includes(c)) depth++
      else if (')]}'.includes(c)) { if (depth-- === 0) break }
      else if (c === ',' && depth === 0) { args.push(''); continue }
      args[args.length - 1] += c
    }
    yield args.map(arg => arg.trim())
  }
}

function code(text) {
  const spans = []
  const visit = node => {
    if (ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateLiteralToken(node)) spans.push([node.getStart(), node.end])
    else ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, true))
  return spans.reduce((out, [from, to]) => out.slice(0, from) + ' '.repeat(to - from) + out.slice(to), text)
}

const sleeps = text => [...callArgs(text, 'setTimeout')].some(args => args.length > 1 && !/^0?$/.test(args[1]))

const IMPORT = /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]|\bimport\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]/g

const mocked = (text, spec) => new RegExp(`\\bvi\\s*\\.\\s*(mock|doMock)\\s*\\(\\s*['"]${spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).test(text)

const candidates = (from, spec) => {
  const base = join(dirname(from), spec)
  return /[\\/]test[\\/]/.test(base) ? [base, base.replace(/\.js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), `${base}.ts`] : []
}

const onDisk = path => statSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, 'utf8') : undefined

function reach(file, read, seen = new Map()) {
  if (seen.has(file)) return seen
  const text = read(file)
  if (text === undefined) return seen
  seen.set(file, text)
  for (const match of text.matchAll(IMPORT)) {
    for (const next of candidates(file, match[1] ?? match[2])) reach(next, read, seen)
  }
  return seen
}

const SIGNAL = /\bprocess\s*\.\s*kill\s*\(/

const spawns = text => SIGNAL.test(code(text)) || [...text.matchAll(PROCESS)].some(match => !mocked(text, match[1]) && !mocked(text, `node:${match[1]}`))

const real = files => [...files.values()].some(spawns)

export function realProcess(file, read = onDisk) {
  return real(reach(file, read))
}

export function realWaits(file, read = onDisk) {
  const files = reach(file, read)
  const sources = [...files.values()].filter(text => !THE_CLOCK.test(text))
  const spawned = real(files)
  const texts = sources.map(code)
  const faked = texts.some(text => FAKE_CLOCK.test(text))
  const rules = [
    ...ANYWHERE,
    ...(spawned ? [FIXED_TIMEOUT] : []),
    ...(faked ? [] : spawned ? texts.some(text => SLOW_MACHINE_BOUND.test(text)) ? [] : WALL_READINGS : [...WALL_WAITS, ...WALL_READINGS]),
  ]
  return [
    ...(!spawned && sources.some(text => TIMERS_PROMISES.test(text) && !mocked(text, 'node:timers/promises') && !mocked(text, 'timers/promises')) ? ['sleeps on node:timers/promises'] : []),
    ...(!faked && !spawned && texts.some(sleeps) ? ['sleeps on setTimeout'] : []),
    ...rules.filter(([, pattern]) => texts.some(text => pattern.test(text))).map(([name]) => name),
  ]
}

const testFiles = (root = ROOT) => execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(file => TEST_FILE.test(file))

export const realProcessTests = (root = ROOT) => testFiles(root).filter(file => realProcess(join(root, file)))

export const realWaitTests = (root = ROOT) => testFiles(root).map(file => [file, realWaits(join(root, file))]).filter(([, found]) => found.length > 0)
