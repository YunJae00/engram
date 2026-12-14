import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const TEST_FILE = /^(packages\/[^/]+\/(src|test)\/.*\.test\.ts|apps\/desktop\/test\/.*\.test\.ts|orchestration\/.*\.test\.mjs)$/

const FAKE_CLOCK = /\b(useFakeTimers|fakeClock|fakeClockEach|within)\s*\(/

const TO_FAKE = /\btoFake\s*:\s*\[([^\]]*)\]/g

const leavesReal = (text, name) => [...text.matchAll(TO_FAKE)].some(match => !new RegExp(`['"]${name}['"]`).test(match[1]))

const TIMERLESS = /\buseFakeTimers\s*\(\s*\{[^}]*\btoFake\s*:\s*\[(?![^\]]*['"]setTimeout['"])[^\]]*\][^}]*\}\s*\)/g

const fakesTimers = text => FAKE_CLOCK.test(text.replace(TIMERLESS, ''))

const THE_CLOCK = /\bvi\s*\.\s*useFakeTimers\s*=/

const PROCESS = /(?:\bfrom|\bimport\s*\(|\brequire\s*\()\s*['"](?:node:)?(child_process|worker_threads|http|https|net)['"]/g

const TIMERS_PROMISES = /(\bfrom|\bimport\s*\(|\brequire\s*\()\s*['"](node:)?timers\/promises['"]/

const ANYWHERE = [
  ['polls with expect.poll', /\bexpect\s*\.\s*poll\s*\(/],
  ['polls with vi.waitUntil', /\bvi\s*\.\s*waitUntil\s*\(/],
]

const POLLS = ['polls with setInterval', /\bsetInterval\s*\(/]

const REAL_TIMEOUT = ['passes setTimeout on as a value', /(?<!typeof\s+|\bexpect\s*\(\s*|[.\w])setTimeout\b(?!\s*[(:]|\s+as\b)|\.setTimeout\b(?!\s*\()/]

const CLOCKS = ['Date', 'performance']

const wallReadings = clock => {
  const now = `${clock}\\.now\\s*\\(\\s*\\)`
  return [
    ['measures elapsed wall time', new RegExp(`${now}\\s*-\\s*(?![A-Z][A-Z0-9_]*\\b)[A-Za-z_$]`)],
    ['compares against the wall clock', new RegExp(`[\\w)\\]]\\s*[<>]=?\\s*${now}|${now}\\s*[<>]=?\\s*[\\w(]`)],
  ]
}

function wallRead(text, clock, loose) {
  const tests = [], bare = code(text)
  const visit = node => {
    if (ts.isCallExpression(node) && /^(it|test)$/.test(callee(node.expression)) && node.arguments.length > 1) tests.push([node.getStart(), node.end])
    else ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, true))
  const rest = tests.reduce((out, [from, to]) => out.slice(0, from) + ' '.repeat(to - from) + out.slice(to), bare)
  const real = ([from, to]) => FAKE_CLOCK.test(bare.slice(from, to)) ? leavesReal(text.slice(from, to), clock) : loose
  return wallReadings(clock).filter(([, pattern]) => loose && pattern.test(rest) || tests.some(span => real(span) && pattern.test(bare.slice(...span)))).map(([name]) => name)
}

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
  const unfaked = test => !(test && fakesTimers(test.getText()))
  const visit = (node, test, hook, inside) => {
    if (ts.isCallExpression(node)) {
      const name = last(node)
      if (!test && /^(it|test)$/.test(node.expression.getText().split('.')[0])) {
        if (node.arguments.some(arg => ts.isFunctionLike(arg) && arg.modifiers?.some(one => one.kind === ts.SyntaxKind.AsyncKeyword))) found.tests.push(fakesTimers(node.getText()))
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
    ...(spawned ? [FIXED_TIMEOUT] : [REAL_TIMEOUT]),
    ...(spawned ? faked || texts.some(text => SLOW_MACHINE_BOUND.test(text)) ? [] : CLOCKS.flatMap(wallReadings) : faked ? [] : [POLLS]),
  ]
  return [...new Set([
    ...(spawned ? [] : CLOCKS.flatMap(clock => sources.flatMap(text => wallRead(text, clock, !faked || sources.some(one => leavesReal(one, clock)))))),
    ...(!spawned && sources.some(text => TIMERS_PROMISES.test(text) && !mocked(text, 'node:timers/promises') && !mocked(text, 'timers/promises')) ? ['sleeps on node:timers/promises'] : []),
    ...(!spawned && unclocked(sources, 'sleeps') ? ['sleeps on setTimeout'] : []),
    ...(!spawned && unclocked(sources, 'window') ? ['hands product code a wall deadline'] : []),
    ...rules.filter(([, pattern]) => texts.some(text => pattern.test(text))).map(([name]) => name),
    ...(touchesFiles(sources) && sources.some(stepsUntilDone) ? ['steps the fake clock until work ends'] : []),
  ])]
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

export const ownLimitTests = (root = ROOT) => testFiles(root).map(file => [file, [...new Set(ownLimits(readFileSync(join(root, file), 'utf8'), realProcess(join(root, file)) ? 0 : TEST_TIMEOUT_MS).map(one => one.rule))]]).filter(([, found]) => found.length > 0)

const amount = node => ts.isNumericLiteral(node) ? Number(node.text) : node.getText()

const ownLimit = args => {
  const last = args.at(-1), options = args.find(ts.isObjectLiteralExpression)?.properties.find(one => one.name?.getText() === 'timeout')
  const fake = args.find(arg => ts.isCallExpression(arg) && arg.expression.getText() === 'within')
  if (fake) return amount(fake.arguments[0])
  if (options) return amount(options.initializer)
  return ts.isFunctionLike(last) || ts.isStringLiteralLike(last) || ts.isObjectLiteralExpression(last) ? undefined : amount(last)
}

export function limits(text) {
  const found = [], seen = new Map()
  const visit = node => {
    if (ts.isCallExpression(node) && TIMED.test(callee(node.expression)) && node.arguments.some(arg => ts.isFunctionLike(arg) || ts.isCallExpression(arg) && arg.expression.getText() === 'within')) {
      const args = [...node.arguments], name = `${callee(node.expression)} ${ts.isStringLiteralLike(args[0]) ? args[0].text : ''}`.trim()
      seen.set(name, (seen.get(name) ?? 0) + 1)
      found.push({ key: seen.get(name) > 1 ? `${name} #${seen.get(name)}` : name, limit: ownLimit(args) })
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, true))
  return found
}

const kept = (now, was) => typeof was === 'number' ? typeof now === 'number' && now <= was : now === was

export function lostLimits(base, head) {
  const was = limits(base), now = limits(head)
  const fresh = now.filter(one => !was.some(old => old.key === one.key))
  return was.filter(old => old.limit !== undefined).flatMap(old => {
    const same = now.find(one => one.key === old.key)
    if (same) return kept(same.limit, old.limit) ? [] : [`${same.limit === undefined ? 'removes' : 'raises'} the ${old.limit} limit of ${old.key}`]
    const moved = fresh.findIndex(one => kept(one.limit, old.limit))
    return moved < 0 ? [`removes the ${old.limit} limit of ${old.key}`] : fresh.splice(moved, 1) && []
  })
}

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })

export function lostLimitTests(root = ROOT, base = git(root, 'merge-base', 'HEAD', 'origin/next').trim()) {
  const rows = git(root, 'diff', '--name-status', '-M', '-z', base).split('\0'), found = []
  for (let at = 0; at < rows.length - 1;) {
    const status = rows[at], from = rows[at + 1], to = status.startsWith('R') ? rows[at + 2] : from
    at += status.startsWith('R') ? 3 : 2
    if (status === 'A' || !TEST_FILE.test(from)) continue
    const lost = lostLimits(git(root, 'show', `${base}:${from}`), onDisk(join(root, to)) ?? '')
    if (lost.length > 0) found.push([to, lost])
  }
  return found
}

export const realProcessTests = (root = ROOT) => testFiles(root).filter(file => realProcess(join(root, file)))

export const realWaitTests = (root = ROOT) => testFiles(root).map(file => [file, realWaits(join(root, file))]).filter(([, found]) => found.length > 0)
