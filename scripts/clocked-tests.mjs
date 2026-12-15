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

const REAL_TIMEOUT = ['passes setTimeout on as a value', /(?<!typeof\s+|\bexpect\s*\(\s*|[.\w])setTimeout\b(?!\s*[(:]|\s+as\b)|\.setTimeout\b(?!\s*\()/]

const CLOCKS = ['Date', 'performance']

const wallReadings = clock => {
  const now = `${clock}\\.now\\s*\\(\\s*\\)`
  return [
    ['measures elapsed wall time', new RegExp(`${now}\\s*-\\s*(?![A-Z][A-Z0-9_]*\\b)[A-Za-z_$]`, 'g'), clock],
    ['compares against the wall clock', new RegExp(`[\\w)\\]]\\s*[<>]=?\\s*${now}|${now}\\s*[<>]=?\\s*[\\w(]`, 'g'), clock],
  ]
}

const WORDED = [...CLOCKS.flatMap(wallReadings), ['polls with setInterval', /\bsetInterval\s*\(/g, 'setTimeout']]

const SLEEPS = 'sleeps on setTimeout', WINDOW = 'hands product code a wall deadline'

const ON_ANY_CLOCK = ['measures elapsed wall time', 'compares against the wall clock']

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

const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const CLOCK_CALL = /^(useFakeTimers|fakeClock|fakeClockEach)$/

const CASE = /^(it|test)$/, GROUP = /^(describe|suite)$/, HOOK = /^before(Each|All)$/

const last = call => call.expression.getText().split('.').pop()

const fakes = (clocks, kind) => clocks.length > 0 && clocks.every(clock => kind === 'setTimeout' ? fakesTimers(clock) : FAKE_CLOCK.test(clock) && !leavesReal(clock, kind))

function laid(text, file) {
  const bare = code(text), tests = [], marks = [], units = []
  const installed = scope => scope ? [...installed(scope.up), ...(scope.text ? [scope.text] : [])] : []
  const visit = (node, scope, hook, inside) => {
    if (ts.isCallExpression(node)) {
      const head = callee(node.expression), from = node.getStart()
      if (CASE.test(head) && node.arguments.length > 1) {
        tests.push({ from, to: node.end, text: bare.slice(from, node.end), waits: node.arguments.some(arg => /\basync\b/.test(arg.getText())), clocks: () => [...installed(scope), ...(FAKE_CLOCK.test(bare.slice(from, node.end)) ? [text.slice(from, node.end)] : [])] })
        return
      }
      if (GROUP.test(head)) { for (const arg of node.arguments) visit(ts.isFunctionLike(arg) ? arg.body : arg, { up: scope, text: '' }, false, false); return }
      if (HOOK.test(last(node))) { for (const arg of node.arguments) visit(arg, scope, true, inside); return }
      if (CLOCK_CALL.test(last(node)) && (hook || !inside)) scope.text += `${node.getText()}\n`
    }
    ts.forEachChild(node, child => visit(child, scope, hook, inside || ts.isFunctionLike(node)))
  }
  const mark = node => {
    if (ts.isCallExpression(node) && last(node) === 'setTimeout' && node.arguments.length > 1 && !/^0?$/.test(node.arguments[1].getText())) marks.push({ rule: SLEEPS, kind: 'setTimeout', at: node.getStart() })
    if (ts.isPropertyAssignment(node) && productWindows().has(node.name.getText()) && /^[1-9]/.test(node.initializer.getText())) marks.push({ rule: WINDOW, kind: 'setTimeout', at: node.getStart() })
    ts.forEachChild(node, mark)
  }
  const source = ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, true)
  visit(source, file, false, false)
  mark(source)
  for (const statement of source.statements) for (const named of ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement]) {
    if (named.name && ts.isIdentifier(named.name)) units.push({ from: named.getStart(), to: named.end, text: bare.slice(named.getStart(), named.end), named: new RegExp(`(?<![\\w$])${escaped(named.name.text)}(?![\\w$])`) })
  }
  for (const [rule, pattern, kind] of WORDED) for (const match of bare.matchAll(pattern)) marks.push({ rule, kind, at: match.index })
  return { tests, marks, units }
}

function offTheFakeClock(sources) {
  const file = { text: '' }, all = sources.map(text => laid(text, file))
  const units = all.flatMap(one => one.units)
  const reached = (text, seen = new Set()) => { for (const unit of units) if (!seen.has(unit) && unit.named.test(text)) reached(unit.text, seen.add(unit)); return seen }
  const every = all.flatMap(one => one.tests).map(test => ({ ...test, uses: reached(test.text) }))
  const waiting = every.filter(test => test.waits)
  const everyTest = kind => (waiting.length ? waiting.map(test => test.clocks()) : [[file.text]]).every(clocks => fakes(clocks, kind))
  return new Set(all.flatMap(({ tests, marks, units }) => marks.filter(({ kind, at }) => {
    const holds = one => one.from <= at && at < one.to, test = tests.find(holds), unit = units.find(holds)
    const users = test ? [test] : every.filter(one => one.uses.has(unit))
    return users.length ? users.some(one => !fakes(one.clocks(), kind)) : !everyTest(kind)
  }).map(one => one.rule)))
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

const IMPORT = /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]|\bimport\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]/g

const mocked = (text, spec) => new RegExp(`\\bvi\\s*\\.\\s*(mock|doMock)\\s*\\(\\s*['"]${escaped(spec)}['"]`).test(text)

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
  const found = offTheFakeClock(sources)
  const held = spawned ? texts.some(text => SLOW_MACHINE_BOUND.test(text)) ? [] : ON_ANY_CLOCK : [...ON_ANY_CLOCK, SLEEPS, WINDOW, 'polls with setInterval']
  return [...new Set([
    ...(!spawned && sources.some(text => TIMERS_PROMISES.test(text) && !mocked(text, 'node:timers/promises') && !mocked(text, 'timers/promises')) ? ['sleeps on node:timers/promises'] : []),
    ...held.filter(rule => found.has(rule)),
    ...[...ANYWHERE, spawned ? FIXED_TIMEOUT : REAL_TIMEOUT].filter(([, pattern]) => texts.some(text => pattern.test(text))).map(([name]) => name),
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
