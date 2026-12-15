import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const TEST_FILE = /^(packages\/[^/]+\/(src|test)\/.*\.test\.ts|apps\/desktop\/test\/.*\.test\.ts|orchestration\/.*\.test\.mjs)$/

const THE_CLOCK = /\bvi\s*\.\s*useFakeTimers\s*=/

const PROCESS = /(?:\bfrom|\bimport\s*\(|\brequire\s*\()\s*['"](?:node:)?(child_process|worker_threads|http|https|net)['"]/g

const TIMERS_PROMISES = /(\bfrom|\bimport\s*\(|\brequire\s*\()\s*['"](node:)?timers\/promises['"]/

const ANYWHERE = [
  ['polls with expect.poll', /\bexpect\s*\.\s*poll\s*\(/],
  ['polls with vi.waitUntil', /\bvi\s*\.\s*waitUntil\s*\(/],
]

const REAL_TIMEOUT = ['passes setTimeout on as a value', /(?<!typeof\s+|\bexpect\s*\(\s*|[.\w])setTimeout\b(?!\s*[(:]|\s+as\b)|\.setTimeout\b(?!\s*\()/]

const SLEEPS = 'sleeps on setTimeout', WINDOW = 'hands product code a wall deadline', POLLS = 'polls with setInterval', ELAPSED = 'measures elapsed wall time', DEADLINE = 'compares against the wall clock'

const ON_ANY_CLOCK = [ELAPSED, DEADLINE]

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

const CASE = /^(it|test)$/, GROUP = /^(describe|suite)$/, BEFORE = /^before(Each|All)$/, AFTER = /^after(Each|All)$/

const INSTALL = /^(useFakeTimers|fakeClock|fakeClockEach|within)$/

const KIND = { setTimeout: 1, Date: 2, performance: 4 }

const EVERY_KIND = 7

const ORDER = new Set([ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken])

const ORDERED = /^toBe(LessThan|GreaterThan)(OrEqual)?$/

const SUM = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken, ts.SyntaxKind.AsteriskAsteriskToken])

const last = call => call.expression.getText().split('.').pop()

const installed = call => {
  const picked = call.arguments.filter(ts.isObjectLiteralExpression).flatMap(arg => arg.properties).find(one => one.name?.getText() === 'toFake')
  if (last(call) !== 'useFakeTimers' || !picked) return EVERY_KIND
  return ts.isArrayLiteralExpression(picked.initializer) ? picked.initializer.elements.reduce((kinds, one) => kinds | (ts.isStringLiteralLike(one) && KIND[one.text] || 0), 0) : 0
}

const used = node => ts.isIdentifier(node) && (node.parent.name !== node || ts.isShorthandPropertyAssignment(node.parent))

const called = node => {
  const whole = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node
  return (ts.isCallExpression(whole.parent) || ts.isNewExpression(whole.parent)) && whole.parent.expression === whole
}

function readings(source) {
  const held = new Map()
  const holds = node => ts.isSourceFile(node) || ts.isBlock(node) || ts.isFunctionLike(node) || ts.isIterationStatement(node, false) || ts.isCaseBlock(node) || ts.isModuleBlock(node)
  const find = use => { for (let up = use.parent; up; up = up.parent) { const one = held.get(up)?.get(use.text); if (one) return one } }
  const declare = node => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      let at = node.parent
      while (!holds(at)) at = at.parent
      if (!held.has(at)) held.set(at, new Map())
      held.get(at).set(node.name.text, { from: node.initializer ? [node.initializer] : [] })
    }
    ts.forEachChild(node, declare)
  }
  const assign = node => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)) find(node.left)?.from.push(node.right)
    ts.forEachChild(node, assign)
  }
  declare(source)
  assign(source)
  const fixed = (node, seen = new Set()) => {
    if (ts.isNumericLiteral(node)) return true
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return fixed(node.expression, seen)
    if (ts.isPrefixUnaryExpression(node)) return fixed(node.operand, seen)
    if (ts.isBinaryExpression(node)) return SUM.has(node.operatorToken.kind) && fixed(node.left, seen) && fixed(node.right, seen)
    if (!used(node)) return false
    if (/^[A-Z][A-Z0-9_]*$/.test(node.text)) return true
    const one = find(node)
    return one !== undefined && !seen.has(one) && one.from.length > 0 && one.from.every(from => fixed(from, seen.add(one)))
  }
  const inner = node => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
  const read = (node, seen = new Set()) => {
    if (inner(node)) return read(node.expression, seen)
    if (ts.isNewExpression(node)) return node.expression.getText() !== 'Date' ? 0 : node.arguments?.length ? read(node.arguments[0], seen) : KIND.Date
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const on = node.expression.expression, name = node.expression.name.text
      if (name === 'now') return KIND[on.getText().split('.').pop()] & (KIND.Date | KIND.performance)
      if (on.getText() === 'Math') return node.arguments.reduce((kinds, arg) => kinds | read(arg, seen), 0)
      return name === 'getTime' || name === 'valueOf' ? read(on, seen) : 0
    }
    if (ts.isCallExpression(node)) return ts.isIdentifier(node.expression) ? read(node.expression, seen) : 0
    if (ts.isArrowFunction(node)) return ts.isBlock(node.body) ? 0 : read(node.body, seen)
    if (ts.isBinaryExpression(node)) return SUM.has(node.operatorToken.kind) && !elapsed(node, seen) ? read(node.left, seen) | read(node.right, seen) : 0
    if (ts.isPrefixUnaryExpression(node)) return read(node.operand, seen)
    const one = used(node) ? find(node) : undefined
    if (!one || seen.has(one)) return 0
    seen.add(one)
    return one.from.reduce((kinds, from) => kinds | read(from, seen), 0)
  }
  const elapsed = (node, seen = new Set()) => {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.MinusToken) return 0
    const left = read(node.left, seen), right = read(node.right, seen)
    return (left && !fixed(node.right) ? left : 0) | (right && !fixed(node.left) ? right : 0)
  }
  const shifted = (node, seen = new Set()) => {
    if (inner(node)) return shifted(node.expression, seen)
    if (ts.isBinaryExpression(node)) return read(node) !== 0
    const one = used(node) ? find(node) : undefined
    return one !== undefined && !seen.has(one) && one.from.some(from => shifted(from, seen.add(one)))
  }
  const asserted = node => { while (node && !(ts.isCallExpression(node) && node.expression.getText() === 'expect')) node = node.expression; return node?.arguments ?? [] }
  const compared = node => {
    if (ts.isBinaryExpression(node) && ORDER.has(node.operatorToken.kind)) return read(node.left) | read(node.right)
    if (!ts.isCallExpression(node) || !ORDERED.test(last(node))) return 0
    const sides = [...asserted(node.expression), ...node.arguments]
    return sides.some(side => shifted(side)) ? sides.reduce((kinds, side) => kinds | read(side), 0) : 0
  }
  return { elapsed, compared }
}

const kinds = mask => Object.values(KIND).filter(kind => mask & kind)

function laid(text, named) {
  const source = ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, true)
  const { elapsed, compared } = readings(source)
  const file = { node: source, post: [] }, scopes = [file], tests = [], apart = new Set(), units = new Map(), hooks = new Set()
  const lay = (node, scope, loose) => {
    if (ts.isCallExpression(node)) {
      const head = callee(node.expression)
      if (CASE.test(head) && node.arguments.length > 1) { apart.add(node); tests.push({ node, scope }); return }
      if (GROUP.test(head)) {
        apart.add(node)
        const inner = { up: scope, node, post: [] }
        scopes.push(inner)
        for (const arg of node.arguments.filter(ts.isFunctionLike)) { hooks.add(arg); lay(arg.body, inner, true) }
        return
      }
      if (loose && AFTER.test(last(node))) { apart.add(node); scope.post.push({ node, each: last(node) === 'afterEach' }); return }
      if (BEFORE.test(last(node))) for (const arg of node.arguments.filter(ts.isFunctionLike)) hooks.add(arg)
    }
    if (loose && (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name)) {
      const whole = !ts.isVariableDeclaration(node) || node.initializer !== undefined && ts.isFunctionLike(node.initializer)
      const unit = { node, whole, memo: new Map() }
      units.set(node, unit)
      named.set(node.name.text, [...named.get(node.name.text) ?? [], unit])
    }
    ts.forEachChild(node, child => lay(child, scope, loose && !ts.isFunctionLike(node)))
  }
  lay(source, file, true)
  const items = (root, mode) => {
    const out = []
    const visit = (node, at) => {
      if (node !== root && apart.has(node)) return
      const unit = units.get(node)
      if (unit) at = { ...at, unit }
      const push = item => {
        const carried = at.unit !== undefined && (at.unit.whole || item.rule === WINDOW || item.held === true)
        if (mode === 'unit' ? !carried : carried) return
        if (mode === 'scope' && at.deep && item.kinds !== undefined) return
        out.push({ ...item, each: at.each || item.each === true, late: mode === 'scope' && at.deep })
      }
      if (ts.isCallExpression(node)) {
        const name = last(node)
        if (INSTALL.test(name)) push({ kinds: installed(node), each: name === 'fakeClockEach' })
        if (name === 'useRealTimers') push({ restore: true })
        if (name === 'setTimeout' && node.arguments.length > 1 && !/^0?$/.test(node.arguments[1].getText())) push({ rule: SLEEPS, kind: KIND.setTimeout })
        if (name === 'setInterval') push({ rule: POLLS, kind: KIND.setTimeout })
        if (name === 'beforeEach') at = { ...at, each: true }
      }
      if (ts.isPropertyAssignment(node) && productWindows().has(node.name.getText()) && /^[1-9]/.test(node.initializer.getText())) push({ rule: WINDOW, kind: KIND.setTimeout })
      for (const kind of kinds(elapsed(node))) push({ rule: ELAPSED, kind })
      for (const kind of kinds(compared(node))) push({ rule: DEADLINE, kind })
      if ((used(node) || ts.isIdentifier(node) && ts.isPropertyAccessExpression(node.parent)) && named.has(node.text) && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent)) push({ name: node.text, held: !called(node) })
      const deep = at.deep || ts.isFunctionLike(node) && !hooks.has(node)
      ts.forEachChild(node, child => visit(child, { ...at, deep }))
    }
    visit(root, { deep: false, each: false })
    return [...out.filter(item => !item.late), ...out.filter(item => item.late)]
  }
  const lazily = (node, mode) => { let made; return () => made ??= items(node, mode) }
  for (const unit of units.values()) unit.items = lazily(unit.node, 'unit')
  for (const scope of scopes) { scope.pre = lazily(scope.node, 'scope'); for (const post of scope.post) post.items = lazily(post.node, 'run') }
  for (const test of tests) test.items = lazily(test.node, 'run')
  return { tests, scopes }
}

const chain = scope => scope ? [...chain(scope.up), scope] : []

function offTheFakeClock(sources) {
  const named = new Map(), found = new Set(), open = new Set()
  const all = sources.map(text => laid(text, named))
  const restores = (items, seen = new Set()) => items.some(item => item.restore || item.name !== undefined && named.get(item.name).some(unit => !seen.has(unit) && restores(unit.items(), seen.add(unit))))
  const run = (items, state, lost) => {
    for (const item of items) {
      const gone = lost && !item.each
      if (item.kinds !== undefined) { if (!gone) state = state === undefined ? item.kinds : state & item.kinds }
      else if (item.restore) state = undefined
      else if (item.rule) { if (!(state & item.kind)) found.add(item.rule) }
      else for (const unit of named.get(item.name)) {
        if (open.has(unit)) continue
        const key = `${state} ${gone}`
        if (!unit.memo.has(key)) { open.add(unit); unit.memo.set(key, [run(unit.items(), state, gone)]); open.delete(unit) }
        state = unit.memo.get(key)[0]
      }
    }
    return state
  }
  const tests = all.flatMap(one => one.tests).map(test => ({ ...test, up: chain(test.scope) }))
  for (const test of tests) {
    const each = restores(test.items()) || test.up.some(scope => restores(scope.pre().filter(item => item.each)) || scope.post.some(post => post.each && restores(post.items())))
    test.up.forEach((scope, at) => { scope.lost ||= each || test.up.slice(at + 1).some(inner => restores(inner.pre().filter(item => !item.each))) })
  }
  const entered = up => up.reduce((state, scope) => run(scope.pre(), state, scope.lost === true), undefined)
  for (const test of tests) {
    let state = run(test.items(), entered(test.up), false)
    for (const scope of [...test.up].reverse()) for (const post of scope.post) if (post.each) state = run(post.items(), state, false)
  }
  for (const scope of all.flatMap(one => one.scopes)) {
    const state = entered(chain(scope))
    for (const post of scope.post) if (!post.each) run(post.items(), state, false)
  }
  return found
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
  const held = spawned ? texts.some(text => SLOW_MACHINE_BOUND.test(text)) ? [] : ON_ANY_CLOCK : [...ON_ANY_CLOCK, SLEEPS, WINDOW, POLLS]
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
