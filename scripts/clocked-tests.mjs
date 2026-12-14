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
]

const WALL_READINGS = [
  ['measures elapsed wall time', new RegExp(`${NOW}\\s*-\\s*(?![A-Z][A-Z0-9_]*\\b)[A-Za-z_$]`)],
  ['compares against the wall clock', new RegExp(`[\\w)\\]]\\s*[<>]=?\\s*${NOW}|${NOW}\\s*[<>]=?\\s*[\\w(]`)],
]

const SLOW_MACHINE_BOUND = /\bruntimeMs\s*\(/

const FIXED_TIMEOUT = ['kills real work at a fixed wall timeout', /\btimeout\s*:\s*[1-9]/]

function code(text) {
  const spans = []
  const visit = node => {
    if (ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateLiteralToken(node)) spans.push([node.getStart(), node.end])
    else ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, true))
  return spans.reduce((out, [from, to]) => out.slice(0, from) + ' '.repeat(to - from) + out.slice(to), text)
}

const SOURCE_FILE = /^(packages\/[^/]+|apps\/desktop)\/src\/.*\.ts$/

const OPTION_WINDOW = /\b(?:deps|options|opts)\??\.(\w+Ms)\b/g

let windows

const productWindows = () => windows ??= new Set(execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0')
  .filter(file => SOURCE_FILE.test(file) && !file.endsWith('.test.ts'))
  .flatMap(file => [...readFileSync(join(ROOT, file), 'utf8').matchAll(OPTION_WINDOW)].map(match => match[1])))

const CLOCK_CALL = /^(useFakeTimers|fakeClock|fakeClockEach)$/

const last = call => call.expression.getText().split('.').pop()

function clocked(text) {
  const found = { sleeps: false, window: false, everyTest: false, tests: [] }
  const unfaked = test => !(test && FAKE_CLOCK.test(test.getText()))
  const visit = (node, test, hook, inside) => {
    if (ts.isCallExpression(node)) {
      const name = last(node)
      if (!test && /^(it|test)$/.test(node.expression.getText().split('.')[0])) {
        if (node.arguments.some(arg => ts.isFunctionLike(arg) && arg.modifiers?.some(one => one.kind === ts.SyntaxKind.AsyncKeyword))) found.tests.push(FAKE_CLOCK.test(node.getText()))
        for (const arg of node.arguments) visit(arg, node, hook, inside)
        return
      }
      if (/^before(Each|All)$/.test(name)) { for (const arg of node.arguments) visit(arg, test, true, inside); return }
      if (CLOCK_CALL.test(name) && (hook || !inside)) found.everyTest = true
      if (name === 'setTimeout' && node.arguments.length > 1 && !/^0?$/.test(node.arguments[1].getText()) && unfaked(test)) found.sleeps = true
    }
    if (ts.isPropertyAssignment(node) && productWindows().has(node.name.getText()) && /^[1-9]/.test(node.initializer.getText()) && unfaked(test)) found.window = true
    ts.forEachChild(node, child => visit(child, test, hook, inside || ts.isFunctionLike(node)))
  }
  visit(ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, true))
  return { sleeps: found.sleeps, window: found.window, everyTest: found.everyTest || found.tests.length > 0 && found.tests.every(Boolean) }
}

const ADVANCE = /^advanceTimers(ByTime|ToNextTimer)(Async)?$/

function stepsUntilDone(text) {
  let found = false
  const advances = node => { let hit = false; const look = one => { if (ts.isCallExpression(one) && ADVANCE.test(last(one))) hit = true; else ts.forEachChild(one, look) }; look(node); return hit }
  const visit = node => {
    const loop = ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isForStatement(node)
    if (loop && node.expression !== undefined || ts.isForStatement(node) && node.condition) {
      const own = new Set(ts.isForStatement(node) && node.initializer && ts.isVariableDeclarationList(node.initializer) ? node.initializer.declarations.map(one => one.name.getText()) : [])
      const names = []
      const collect = one => { if (ts.isIdentifier(one)) names.push(one.text); ts.forEachChild(one, collect) }
      collect(ts.isForStatement(node) ? node.condition : node.expression)
      if (names.some(name => !own.has(name)) && advances(node.statement)) found = true
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, true))
  return found
}

const unclocked = (texts, kind) => {
  const all = texts.map(clocked)
  return !all.some(one => one.everyTest) && all.some(one => one[kind])
}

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

const FILES = /(?:\bfrom|\bimport\s*\(|\brequire\s*\()\s*['"](?:node:)?(fs|fs\/promises)['"]/g

const touchesFiles = texts => texts.some(text => [...text.matchAll(FILES)].some(match => !mocked(text, match[1]) && !mocked(text, `node:${match[1]}`)))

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
    ...(!spawned && unclocked(sources, 'sleeps') ? ['sleeps on setTimeout'] : []),
    ...(!spawned && unclocked(sources, 'window') ? ['hands product code a wall deadline'] : []),
    ...rules.filter(([, pattern]) => texts.some(text => pattern.test(text))).map(([name]) => name),
    ...(touchesFiles(sources) && sources.some(stepsUntilDone) ? ['steps the fake clock until work ends'] : []),
  ]
}

const testFiles = (root = ROOT) => execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(file => TEST_FILE.test(file))

export const TEST_TIMEOUT_MS = 120_000

const TIMED = /^(it|test|describe|beforeEach|beforeAll|afterEach|afterAll)$/

const STOPPED_CLOCK = /\bwallClock\s*\.\s*now\s*=/

const callee = node => { while (!ts.isIdentifier(node) && (node.expression ?? node.tag)) node = node.expression ?? node.tag; return node.getText() }

export function ownLimits(text, floor = TEST_TIMEOUT_MS) {
  const found = []
  const visit = node => {
    if (ts.isCallExpression(node) && node.arguments.length > 1) {
      const args = [...node.arguments], limit = args.at(-1), before = args.at(-2)
      if (node.expression.getText().replace(/\s/g, '') === 'vi.waitFor') found.push({ rule: 'hands vi.waitFor a wall timeout it never reads', from: before.end, to: limit.end })
      else if (TIMED.test(callee(node.expression)) && args.some(ts.isFunctionLike) && !STOPPED_CLOCK.test(node.getText())) {
        if (ts.isNumericLiteral(limit) && Number(limit.text) < floor) found.push({ rule: 'gives itself a shorter wall timeout than the project', from: before.end, to: limit.end })
        if (args.some(arg => ts.isObjectLiteralExpression(arg) && arg.properties.some(one => one.name?.getText() === 'timeout'))) found.push({ rule: 'gives itself a wall timeout in its options', from: node.getStart(), to: node.getStart() })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, true))
  return found
}

export const ownLimitTests = (root = ROOT) => testFiles(root).map(file => [file, [...new Set(ownLimits(readFileSync(join(root, file), 'utf8')).map(one => one.rule))]]).filter(([, found]) => found.length > 0)

export const realProcessTests = (root = ROOT) => testFiles(root).filter(file => realProcess(join(root, file)))

export const realWaitTests = (root = ROOT) => testFiles(root).map(file => [file, realWaits(join(root, file))]).filter(([, found]) => found.length > 0)
