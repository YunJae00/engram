import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { lostLimits, lostLimitTests, ownLimits, ownLimitTests, realProcess, realWaits, realWaitTests, TEST_TIMEOUT_MS } from './clocked-tests.mjs'

const scan = (files, name) => realWaits(`/r/test/${name}`, file => files[file.replaceAll('\\', '/')])

test('a test that sleeps, polls or reads the wall clock off the fake clock is named with what it does', () => {
  const files = {
    '/r/test/sleep.test.ts': 'await new Promise(done => setTimeout(done, 40))',
    '/r/test/nap.test.ts': "import { setTimeout as nap } from 'node:timers/promises'\nawait nap(40)",
    '/r/test/poll.test.ts': 'const id = setInterval(check, 5)',
    '/r/test/stock-poll.test.ts': 'await expect.poll(() => rows.length).toBe(3)',
    '/r/test/until.test.ts': 'await vi.waitUntil(() => rows.length === 3)',
    '/r/test/elapsed.test.ts': 'const t0 = performance.now()\nawait work()\nconst took = performance.now() - t0\nexpect(took).toBeLessThan(900)',
    '/r/test/deadline.test.ts': 'const end = Date.now() + 500\nwhile (Date.now() < end) await step()',
    '/r/test/bound.test.ts': 'await engine.run(job, { timeoutMs: 250 })',
    '/r/test/through.test.ts': "import { later } from './helpers/later.js'\nawait later()",
    '/r/test/helpers/later.ts': 'export const later = () => new Promise(go => setTimeout(go, 15))',
    '/r/test/one-faked.test.ts': "const slow = () => new Promise(go => setTimeout(go, 80))\nit('faked', async () => { vi.useFakeTimers(); await slow() })\nit('real', async () => { await slow() })",
    '/r/test/beside-faked.test.ts': "it('faked', async () => { vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(5) })\nit('real', async () => { await new Promise(go => setTimeout(go, 30)) })",
  }
  assert.deepEqual(Object.fromEntries(Object.keys(files).filter(file => file.endsWith('.test.ts')).map(file => [file.slice(8, -8), scan(files, file.slice(8))])), {
    sleep: ['sleeps on setTimeout'],
    nap: ['sleeps on node:timers/promises'],
    poll: ['polls with setInterval'],
    'stock-poll': ['polls with expect.poll'],
    until: ['polls with vi.waitUntil'],
    elapsed: ['measures elapsed wall time'],
    deadline: ['compares against the wall clock'],
    bound: ['hands product code a wall deadline'],
    through: ['sleeps on setTimeout'],
    'one-faked': ['sleeps on setTimeout'],
    'beside-faked': ['sleeps on setTimeout'],
  })
})

test('a timestamp value, a zero tick, a turn-based wait and anything under the fake clock pass', () => {
  const files = {
    '/r/test/stamp.test.ts': 'const row = { at: Date.now(), old: Date.now() - 86_400_000, soon: new Date(Date.now() + HOUR).toISOString() }\nexpect(saved.at).toBeGreaterThanOrEqual(row.at)',
    '/r/test/tick.test.ts': 'await new Promise(next => setTimeout(next, 0))\nawait new Promise(next => setTimeout(next))\nawait new Promise(next => setImmediate(next))',
    '/r/test/wait.test.ts': 'await vi.waitFor(() => expect(rows).toHaveLength(3))',
    '/r/test/typed.test.ts': 'let timer: ReturnType<typeof setTimeout> | undefined\nclearTimeout(timer)',
    '/r/test/quoted.test.ts': "expect(source).not.toMatch(/setTimeout|setInterval\\(/)\nexpect(text).toBe('await new Promise(go => setTimeout(go, 500))')",
    '/r/test/mocked.test.ts': "import { setTimeout as sleep } from 'node:timers/promises'\nvi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }))\nexpect(sleep).toHaveBeenCalledWith(50)",
    '/r/test/faked.test.ts': 'vi.useFakeTimers()\nconst from = Date.now()\nconst done = new Promise(go => setTimeout(go, 30_000))\nawait vi.advanceTimersByTimeAsync(30_000)\nconst took = Date.now() - from\nexpect(took).toBe(30_000)\nawait engine.run(job, { timeoutMs: 250 })',
    '/r/test/clocked.test.ts': "import { fakeClock } from './helpers/fake-clock.js'\nbeforeEach(() => { fakeClock() })\nawait new Promise(done => setTimeout(done, 40))",
    '/r/test/each-faked.test.ts': "const slow = () => new Promise(go => setTimeout(go, 80))\nit('one', async () => { fakeClock(); await slow() })\nit('two', async () => { vi.useFakeTimers(); await slow() })\nit('plain', () => { expect(1).toBe(1) })",
    '/r/test/helpers/fake-clock.ts': "export const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })",
  }
  for (const file of Object.keys(files).filter(file => file.endsWith('.test.ts'))) assert.deepEqual(scan(files, file.slice(8)), [], file)
})

test('a loop that steps the fake clock until work ends is named when the work touches real files, a counted loop or in-memory work passes', () => {
  const files = {
    '/r/test/until-done.test.ts': "import { mkdtemp } from 'node:fs/promises'\nvi.useFakeTimers()\nwhile (!done) { await vi.advanceTimersByTimeAsync(20) }",
    '/r/test/until-spent.test.ts': "import { writeFileSync } from 'fs'\nvi.useFakeTimers()\nfor (let spent = 0; !ended && spent < 9000; spent += 10) await vi.advanceTimersByTimeAsync(10)",
    '/r/test/counted.test.ts': "import { mkdtemp } from 'node:fs/promises'\nvi.useFakeTimers()\nfor (let step = 0; step < 20; step++) await vi.advanceTimersByTimeAsync(250)",
    '/r/test/in-memory.test.ts': "vi.useFakeTimers()\nwhile (!done) await vi.advanceTimersByTimeAsync(25)",
    '/r/test/mocked-fs.test.ts': "import { readFile } from 'node:fs/promises'\nvi.mock('node:fs/promises', () => ({ readFile: vi.fn() }))\nvi.useFakeTimers()\nwhile (!done) await vi.advanceTimersByTimeAsync(25)",
  }
  assert.deepEqual(Object.fromEntries(Object.keys(files).map(file => [file.slice(8, -8), scan(files, file.slice(8))])), {
    'until-done': ['steps the fake clock until work ends'],
    'until-spent': ['steps the fake clock until work ends'],
    counted: [],
    'in-memory': [],
    'mocked-fs': [],
  })
})

test('a time window handed to product code under a name the product reads off its options is named unless that test runs on the fake clock', () => {
  const files = {
    '/r/test/helper-window.test.ts': "const world = () => teamRunner({ run, answerMs: 700 })\nit('reports once', async () => { await world().assign() })",
    '/r/test/one-unfaked.test.ts': "it('faked', async () => { fakeClock(); team({ answerMs: 60 }) })\nit('real', async () => { team({ answerMs: 60 }) })",
    '/r/test/each-test-faked.test.ts': "it('faked', async () => { fakeClock(); team({ answerMs: 60 }) })\nit('plain', () => { expect(1).toBe(1) })",
    '/r/test/hooked.test.ts': "beforeEach(() => { fakeClock() })\nconst world = () => teamRunner({ run, answerMs: 700 })",
    '/r/test/data-field.test.ts': "const row = { hiddenMs: 40, waitedMs: 4200 }\nexpect(format(row)).toContain('4200')",
    '/r/test/zero.test.ts': 'team({ answerMs: 0, cacheMs: 0 })',
  }
  assert.deepEqual(Object.fromEntries(Object.keys(files).map(file => [file.slice(8, -8), scan(files, file.slice(8))])), {
    'helper-window': ['hands product code a wall deadline'],
    'one-unfaked': ['hands product code a wall deadline'],
    'each-test-faked': [],
    hooked: [],
    'data-field': [],
    zero: [],
  })
})

test('a real wait is caught however it is worded', () => {
  const worded = {
    'sleeps on setTimeout': [
      'await new Promise(done => setTimeout(done, 40))',
      'await new Promise<void>(go => { globalThis.setTimeout(() => go(), PAUSE) })',
      'const rest = (ms: number) => new Promise(wake => setTimeout(wake, ms))\nawait rest(3)',
      'setTimeout(function () { finish({ ok: true, rows: [1, 2] }) }, 2 * 50)',
    ],
    'passes setTimeout on as a value': [
      'const rest = promisify(setTimeout)\nawait rest(40)',
      'const later = globalThis.setTimeout\nlater(done, 40)',
    ],
    'sleeps on node:timers/promises': [
      "const { setTimeout: rest } = await import('timers/promises')\nawait rest(40)",
      "const timers = require('node:timers/promises')\nawait timers.setTimeout(40)",
    ],
    'measures elapsed wall time': [
      'const began = Date.now()\nawait work()\nconst took = Date.now() - began\nexpect(took).toBeLessThan(500)',
      'expect(performance.now( ) - run.startedAt).toBeLessThan(500)',
    ],
    'compares against the wall clock': [
      'for (const until = Date.now() + 500; Date.now() <= until;) await step()',
      'while (deadline > performance.now()) await step()',
    ],
  }
  for (const [kind, texts] of Object.entries(worded)) for (const text of texts) assert.ok(realWaits('/r/test/one.test.ts', () => text).includes(kind), `${kind}: ${text}`)
})

test('a test that starts or signals a real process is told apart by what it imports and calls, and keeps real waits but no wall-clock verdict', () => {
  const files = {
    '/r/test/spawned.test.ts': "import { spawnSync } from 'node:child_process'\nconst run = spawnSync('node', ['-v'], { timeout: remaining() })\nawait new Promise(done => setTimeout(done, 300))",
    '/r/test/killed.test.ts': "import { start } from '../src/start.js'\nconst child = start()\nprocess.kill(child.pid!)\nawait new Promise(done => setTimeout(done, 300))",
    '/r/test/capped.test.ts': "import { spawnSync } from 'node:child_process'\nspawnSync('node', ['-v'], { timeout: 15_000 })",
    '/r/test/raced.test.ts': "import { execFile } from 'node:child_process'\nconst t0 = Date.now()\nawait run(execFile)\nconst took = Date.now() - t0\nexpect(took).toBeLessThan(900)",
    '/r/test/allowed.test.ts': "import { execFile } from 'node:child_process'\nconst t0 = Date.now()\nawait run(execFile)\nexpect(Date.now() - t0).toBeLessThan(runtimeMs(900))",
    '/r/test/served.test.ts': "import { createServer } from 'node:http'\nawait new Promise(done => setTimeout(done, 20))",
    '/r/test/stubbed.test.ts': "import { spawn } from 'node:child_process'\nvi.mock('node:child_process', () => ({ spawn: vi.fn() }))\nawait new Promise(done => setTimeout(done, 20))",
    '/r/test/own-pid.test.ts': 'const lock = `${dir}/bots.json.${process.pid}.tmp`',
  }
  const read = file => files[file.replaceAll('\\', '/')]
  assert.deepEqual(Object.keys(files).filter(file => realProcess(file, read)).map(file => file.slice(8, -8)), ['spawned', 'killed', 'capped', 'raced', 'allowed', 'served'])
  assert.deepEqual(scan(files, 'spawned.test.ts'), [])
  assert.deepEqual(scan(files, 'killed.test.ts'), [])
  assert.deepEqual(scan(files, 'capped.test.ts'), ['kills real work at a fixed wall timeout'])
  assert.deepEqual(scan(files, 'raced.test.ts'), ['measures elapsed wall time'])
  assert.deepEqual(scan(files, 'allowed.test.ts'), [])
  assert.deepEqual(scan(files, 'served.test.ts'), [])
  assert.deepEqual(scan(files, 'stubbed.test.ts'), ['sleeps on setTimeout'])
})

test('an imported shared fixture stays clocked with Windows-style paths and CRLF text', () => {
  const root = join('/r', 'test')
  const key = file => file.replaceAll('/', '\\')
  const files = {
    [key(join(root, 'market.test.ts'))]: "import { quote } from './shared-fixture.js'\r\nbeforeEach(() => fakeClock())\r\nit('checks a quote', async () => { await quote() })",
    [key(join(root, 'shared-fixture.ts'))]: 'export const quote = () => new Promise(done => setTimeout(done, 75))\r\n',
  }
  const read = file => files[key(file)]
  assert.deepEqual(realWaits(join(root, 'market.test.ts'), read), [])
  files[key(join(root, 'market.test.ts'))] = "import { quote } from './shared-fixture.js'\r\nit('checks a quote', async () => { await quote() })"
  assert.deepEqual(realWaits(join(root, 'market.test.ts'), read), ['sleeps on setTimeout'])
})

test('a real wait beside a fake clock is named: a timeout kept from before the fake, a clock the fake leaves real, a sleep under a fake that holds no timers', () => {
  const one = text => realWaits('/r/test/one.test.ts', () => text)
  assert.deepEqual(one("const realTimeout = globalThis.setTimeout\nit('follows', async () => { vi.useFakeTimers(); await new Promise(done => realTimeout(done, 50)) })"), ['passes setTimeout on as a value'])
  assert.deepEqual(one("it('is quick', async () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); const started = performance.now(); await work(); const took = performance.now() - started; expect(took).toBeLessThan(5_000) })"), ['measures elapsed wall time'])
  assert.deepEqual(one("it('is quick', async () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); const started = Date.now(); await work(); const took = Date.now() - started; expect(took).toBeLessThan(2_000) })"), ['measures elapsed wall time'])
  assert.deepEqual(one("fakeClockEach()\nconst flushed = async done => { const until = performance.now() + 10_000; while (!await done() && performance.now() < until) await turn() }\nit('sweeps', async () => { vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] }); await flushed(done) })"), ['compares against the wall clock'])
  assert.deepEqual(one("it('loads', async () => { vi.useFakeTimers({ now: DAY, toFake: ['Date'] }); await new Promise(done => setTimeout(done, 5)) })"), ['sleeps on setTimeout'])
})

test('a test driven by the fake clock passes: elapsed time read on a clock the fake holds, a spied timeout, a limit held by within', () => {
  const one = text => realWaits('/r/test/one.test.ts', () => text)
  assert.deepEqual(one("it('takes the window', async () => { fakeClock(); const started = performance.now(), from = Date.now(); await work(); expect(performance.now() - started).toBe(50); expect(Date.now() - from).toBe(50) })"), [])
  assert.deepEqual(one("it('takes the window', async () => { vi.useFakeTimers({ toFake: ['setTimeout', 'Date', 'performance'] }); const started = performance.now(); await work(); expect(performance.now() - started).toBe(50) })"), [])
  assert.deepEqual(one("it('arms', async () => { vi.useFakeTimers(); vi.spyOn(globalThis, 'setTimeout'); await arm(); expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 600_000) })"), [])
  assert.deepEqual(one("it('ends in time', within(15_000, async () => { await new Promise(done => setTimeout(done, 1100)); await work() }))"), [])
  assert.deepEqual(one("it('stops the wall', async () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); let at = 0; wallClock.now = () => at += 10; const from = Date.now(); await settled(work); expect(Date.now() - from).toBe(320) })"), [])
})

test('a real wait in one test is named whatever clock the other tests of the file install: each test is judged on its own clock', () => {
  const one = text => realWaits('/r/test/one.test.ts', () => text)
  const faked = "it('faked', async () => { vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(5) })\n"
  const mixed = {
    'measures elapsed wall time': [
      "it('is quick', async () => { const started = performance.now(); await work(); const took = performance.now() - started; expect(took).toBeLessThan(500) })",
      "it('is quick', async () => { const began = Date.now(); await work(); const took = Date.now() - began; expect(took).toBeLessThan(500) })",
      "it('is quick', () => { const started = performance.now(); work(); const took = performance.now() - started; expect(took).toBeLessThan(50) })",
    ],
    'compares against the wall clock': [
      "it('ends', async () => { const until = performance.now() + 500; while (performance.now() < until) await step() })",
      "it('ends', async () => { for (const until = Date.now() + 500; Date.now() <= until;) await step() })",
    ],
    'sleeps on setTimeout': ["it('rests', async () => { await new Promise(done => setTimeout(done, 30)) })"],
    'polls with setInterval': ["it('polls', async () => { const id = setInterval(check, 5); await seen(); clearInterval(id) })"],
    'hands product code a wall deadline': ["it('bounds', async () => { await team({ answerMs: 60 }) })"],
  }
  for (const [kind, texts] of Object.entries(mixed)) for (const text of texts) {
    assert.deepEqual(one(faked + text), [kind], text)
    assert.deepEqual(one(text + '\n' + faked), [kind], text)
    assert.deepEqual(one(`describe('on the fake clock', () => {\n  beforeEach(() => { fakeClock() })\n  ${faked}})\ndescribe('beside it', () => {\n  ${text}\n})`), [kind], text)
    assert.deepEqual(one(`describe('on the fake clock', () => {\n  fakeClockEach()\n  ${text}\n})`), [], text)
    assert.deepEqual(one(`fakeClockEach()\ndescribe('nested', () => {\n  ${text}\n})`), [], text)
    assert.deepEqual(one(faked + text.replace('=> {', '=> { fakeClock();')), [], text)
  }
  const spawned = "import { execFile } from 'node:child_process'\n"
  assert.deepEqual(one(spawned + faked + mixed['measures elapsed wall time'][0]), ['measures elapsed wall time'])
  assert.deepEqual(one(spawned + faked + "it('is quick', async () => { const started = performance.now(); await run(execFile); expect(performance.now() - started).toBeLessThan(runtimeMs(900)) })"), [])
  const helper = "const quick = async work => { const started = performance.now(); await work(); const took = performance.now() - started; expect(took).toBeLessThan(500) }\n"
  assert.deepEqual(one(helper + faked + "it('real', async () => { await quick(work) })"), ['measures elapsed wall time'])
  assert.deepEqual(one(helper + faked + "it('also faked', async () => { fakeClock(); await quick(work) })\nit('plain', () => { expect(1).toBe(1) })"), [])
  assert.deepEqual(one("beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })\nit('rests', async () => { vi.useFakeTimers(); await new Promise(done => setTimeout(done, 30)) })"), ['sleeps on setTimeout'])
  const shared = {
    '/r/test/keys.test.ts': "import { keyOf } from './contract.js'\nit('reads a key', async () => { expect(await keyOf()).toBeTruthy() })",
    '/r/test/waits.test.ts': "import { until } from './contract.js'\nit('waits', async () => { await until(done) })",
    '/r/test/contract.ts': "export const keyOf = async () => identity()\nexport const until = async done => { const end = Date.now() + 5_000; while (!done() && Date.now() < end) await new Promise(next => setTimeout(next, 5)) }\nexport function contract() {\n  describe('contract', () => {\n    beforeEach(() => { fakeClock() })\n    it('holds', async () => { await until(() => true) })\n  })\n}",
  }
  assert.deepEqual(scan(shared, 'keys.test.ts'), [])
  assert.deepEqual(scan(shared, 'waits.test.ts'), ['compares against the wall clock', 'sleeps on setTimeout'])
})

test('a wait is judged on the clock in effect where it runs: after a switch back to the real clock it is named, in the test, in a hook, in a helper or left behind for the next test', () => {
  const one = text => realWaits('/r/test/one.test.ts', () => text)
  const perf = 'const started = performance.now(); await work(); const took = performance.now() - started; expect(took).toBeLessThan(500)'
  const date = 'const began = Date.now(); await work(); const spent = Date.now() - began; expect(spent).toBeLessThan(500)'
  const elapsed = ['measures elapsed wall time']
  assert.deepEqual(one(`it('faked', async () => { vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(5) })\nit('real', async () => { ${perf} })`), elapsed)
  for (const margin of [perf, date]) for (const install of ['vi.useFakeTimers()', 'fakeClock()', "vi.useFakeTimers({ toFake: ['setTimeout', 'Date', 'performance'] })"]) {
    assert.deepEqual(one(`it('switches', async () => { ${install}; await vi.advanceTimersByTimeAsync(5); vi.useRealTimers(); ${margin} })`), elapsed, margin)
    assert.deepEqual(one(`it('switches twice', async () => { ${install}; vi.useRealTimers(); ${install}; ${margin} })`), [], margin)
    assert.deepEqual(one(`it('ends real', async () => { ${install}; ${margin}; vi.useRealTimers() })`), [], margin)
    assert.deepEqual(one(`it('cleans up', async () => { ${install}; try { ${margin} } finally { vi.useRealTimers() } })`), [], margin)
    assert.deepEqual(one(`it('holds a limit', within(500, async () => { vi.useRealTimers(); ${margin} }))`), elapsed, margin)
    assert.deepEqual(one(`const back = () => { vi.useRealTimers() }\nit('switches in a helper', async () => { ${install}; back(); ${margin} })`), elapsed, margin)
    assert.deepEqual(one(`const quick = async () => { ${margin} }\nit('measures twice', async () => { ${install}; await quick(); vi.useRealTimers(); await quick() })`), elapsed, margin)
    assert.deepEqual(one(`const quick = async () => { ${margin} }\nit('measures once', async () => { ${install}; await quick(); vi.useRealTimers() })`), [], margin)
    assert.deepEqual(one(`beforeEach(() => { ${install} })\nafterEach(() => { vi.useRealTimers() })\nit('one', async () => { ${margin} })\nit('two', async () => { ${margin} })`), [], margin)
    assert.deepEqual(one(`beforeAll(() => { ${install} })\nafterAll(() => { vi.useRealTimers() })\nit('one', async () => { ${margin} })\nit('two', async () => { ${margin} })`), [], margin)
    assert.deepEqual(one(`beforeAll(() => { ${install} })\nafterEach(() => { vi.useRealTimers() })\nit('one', async () => { ${margin} })\nit('two', async () => { ${margin} })`), elapsed, margin)
    assert.deepEqual(one(`${install}\nafterEach(() => { vi.useRealTimers() })\nit('one', async () => { ${margin} })`), elapsed, margin)
    assert.deepEqual(one(`beforeAll(() => { ${install} })\nit('leaves it real', () => { vi.useRealTimers() })\nit('next', async () => { ${margin} })`), elapsed, margin)
    assert.deepEqual(one(`beforeEach(() => { ${install} })\ndescribe('inner', () => {\n  beforeEach(() => { vi.useRealTimers() })\n  it('real', async () => { ${margin} })\n})`), elapsed, margin)
    assert.deepEqual(one(`describe('faked', () => {\n  beforeEach(() => { ${install} })\n  it('measures', async () => { ${margin} })\n})\ndescribe('real', () => {\n  beforeEach(() => { ${install}; vi.useRealTimers() })\n  it('plain', () => { expect(1).toBe(1) })\n})`), [], margin)
    assert.deepEqual(one(`import { execFile } from 'node:child_process'\nit('switches', async () => { ${install}; vi.useRealTimers(); ${margin} })`), elapsed, margin)
  }
  assert.deepEqual(one("it('rests', async () => { vi.useFakeTimers(); vi.useRealTimers(); await new Promise(go => setTimeout(go, 30)) })"), ['sleeps on setTimeout'])
  assert.deepEqual(one("it('polls', async () => { fakeClock(); vi.useRealTimers(); const id = setInterval(check, 5); clearInterval(id) })"), ['polls with setInterval'])
  assert.deepEqual(one("it('bounds', async () => { fakeClock(); vi.useRealTimers(); await team({ answerMs: 60 }) })"), ['hands product code a wall deadline'])
  assert.deepEqual(one("it('ends', async () => { vi.useFakeTimers(); vi.useRealTimers(); const until = Date.now() + 500; while (Date.now() < until) await step() })"), ['compares against the wall clock'])
  assert.deepEqual(one("fakeClockEach()\nafterEach(async () => { vi.useRealTimers(); await new Promise(go => setTimeout(go, 30)) })\nit('works', async () => { await work() })"), ['sleeps on setTimeout'])
})

test('a margin on the real clock is named however its two readings are held, and stamps that are only stored or put in order pass', () => {
  const one = text => realWaits('/r/test/one.test.ts', () => text)
  const named = {
    'measures elapsed wall time': [
      'const t0 = performance.now(); await work(); const t1 = performance.now(); expect(t1 - t0).toBeLessThan(500)',
      'let from: number; from = Date.now(); await work(); const now = Date.now(); const took = now - from; expect(took).toBeLessThan(500)',
      'const end = Date.now() + 500; await work(); expect(end - Date.now()).toBeGreaterThan(0)',
      'const from = new Date(); await work(); expect(new Date().getTime() - from.getTime()).toBeLessThan(500)',
      'const now = () => performance.now(), from = now(); await work(); expect(Math.round(now() - from)).toBeLessThan(500)',
      'expect(Math.abs(visit.at - (Date.now() - 86_400_000))).toBeLessThan(5_000)',
    ],
    'compares against the wall clock': [
      'const end = Date.now() + 500; await work(); const now = Date.now(); if (now > end) throw new Error()',
      'const t0 = performance.now(); await work(); const t1 = performance.now(); expect(t1).toBeLessThan(t0 + 500)',
      'const t0 = Date.now(); await work(); expect(Date.now()).toBeLessThanOrEqual(t0 + 500)',
    ],
  }
  for (const [kind, texts] of Object.entries(named)) for (const text of texts) {
    assert.deepEqual(one(`it('real', async () => { ${text} })`), [kind], text)
    assert.deepEqual(one(`it('faked', async () => { fakeClock(); ${text} })`), [], text)
    assert.deepEqual(one(`it('switched', async () => { fakeClock(); vi.useRealTimers(); ${text} })`), [kind], text)
  }
  assert.deepEqual(one("it('stores stamps', async () => { const before = Date.now(), row = await save({ wait: 5, at: before - DAY }); expect(row.old).toBe(before - 86_400_000); expect(row.at).toBeGreaterThanOrEqual(before); expect(row.at).toBeLessThanOrEqual(Date.now()); expect(rows.sort((a, b) => a.at - b.at)).toHaveLength(2) })"), [])
  assert.deepEqual(one("const wait = (ms: number) => new Promise(go => setTimeout(go, ms))\nconst MAKERS = [{ wait: 2_000, make: slow }]\nfunction slow() { return wait(40) }\nbeforeEach(() => { fakeClock() })\ndescribe.each(MAKERS)('each maker', maker => {\n  it('makes', async () => { await maker.make() })\n})"), [])
  assert.deepEqual(one("const wait = (ms: number) => new Promise(go => setTimeout(go, ms))\nconst MAKERS = [{ make: slow }]\nfunction slow() { return wait(40) }\ndescribe.each(MAKERS)('each maker', maker => {\n  it('makes', async () => { await maker.make() })\n})"), ['sleeps on setTimeout'])
})

test('no test in this repo waits on real time', () => {
  assert.deepEqual(realWaitTests(), [])
})

test('a test, hook or wait that sets a wall limit of its own is named, and one that stops the wall clock to read its timeout as a number is not', () => {
  const rules = text => ownLimits(text).map(one => one.rule)
  const short = 'gives itself a shorter wall timeout than the project'
  assert.deepEqual(rules("it('ends', async () => { await work() }, 300)"), [short])
  assert.deepEqual(rules("test.each(rows)('row %s', async row => { await work(row) }, 20_000)"), [short])
  assert.deepEqual(rules('describe(\'slow\', () => {\n  beforeAll(async () => { await boot() }, 45000)\n})'), [short])
  assert.deepEqual(rules("it('ends', { timeout: 2_000 }, async () => { await work() })"), ['gives itself a wall timeout in its options'])
  assert.deepEqual(rules("await vi.waitFor(() => expect(seen).toBe(2), { timeout: 15_000, interval: 30 })"), ['hands vi.waitFor a wall timeout it never reads'])
  assert.deepEqual(rules('await vi . waitFor(check, 5_000)'), ['hands vi.waitFor a wall timeout it never reads'])
  assert.deepEqual(rules(`it('builds the index', async () => { await build() }, ${TEST_TIMEOUT_MS * 2})`), [])
  assert.deepEqual(rules("it('ends', async () => { await work() })\nawait vi.waitFor(() => expect(seen).toBe(2))"), [])
  assert.deepEqual(rules("it('gives up at nine tenths', async ({ task }) => { wallClock.now = () => at; arm(task.timeout); await wait() }, 300)"), [])
  assert.deepEqual(rules("const w = await world(async seen => { await seen.go() }, 40)\nsetTimeout(() => { done() }, 500)"), [])
  assert.deepEqual(ownLimits("it('ends', async () => {}, 300)").map(one => "it('ends', async () => {}, 300)".slice(one.from, one.to)), [', 300'])
})

test('no test in this repo sets a wall limit of its own below the project timeout', () => {
  assert.deepEqual(ownLimitTests(), [])
})

test('a test or hook whose limit is gone or higher than on the base is named, in every form a limit takes', () => {
  const base = "it('ends', async () => { await work() }, 15000)\nit.each(rows)('row %s', { timeout: 20_000 }, async row => { await work(row) })\ndescribe('slow', () => {\n  beforeAll(async () => { await boot() }, 45_000)\n  it('builds', async () => { await build() }, 240_000)\n  it('runs the runtime', async () => { await run() }, runtimeMs(30_000))\n})"
  assert.deepEqual(lostLimits(base, base), [])
  assert.deepEqual(lostLimits(base, base.replace(', 15000)', ')')), ['removes the 15000 limit of it ends'])
  assert.deepEqual(lostLimits(base, base.replace(', 15000)', ', 120_000)')), ['raises the 15000 limit of it ends'])
  assert.deepEqual(lostLimits(base, base.replace('{ timeout: 20_000 }, ', '')), ['removes the 20000 limit of it row %s'])
  assert.deepEqual(lostLimits(base, base.replace('20_000', '60_000')), ['raises the 20000 limit of it row %s'])
  assert.deepEqual(lostLimits(base, base.replace(', 45_000)', ')')), ['removes the 45000 limit of beforeAll'])
  assert.deepEqual(lostLimits(base, base.replace('240_000', '600_000')), ['raises the 240000 limit of it builds'])
  assert.deepEqual(lostLimits(base, base.replace('runtimeMs(30_000)', 'runtimeMs(90_000)')), ['raises the runtimeMs(30_000) limit of it runs the runtime'])
  assert.deepEqual(lostLimits(base, base.replace("it('ends', async () => { await work() }, 15000)", "it('ends', within(20_000, async () => { await work() }))")), ['raises the 15000 limit of it ends'])
  assert.deepEqual(lostLimits(base, base.replace("it('ends', async () => { await work() }, 15000)\n", '')), ['removes the 15000 limit of it ends'])
  assert.deepEqual(lostLimits(base, ''), ['removes the 15000 limit of it ends', 'removes the 20000 limit of it row %s', 'removes the 45000 limit of beforeAll', 'removes the 240000 limit of it builds', 'removes the runtimeMs(30_000) limit of it runs the runtime'])
})

test('a limit kept, tightened, moved onto the fake clock or carried by a retitled test passes, and so does a new test', () => {
  const base = "it('ends', async () => { await work() }, 15000)\nit('plain', async () => { await work() })"
  assert.deepEqual(lostLimits(base, base.replace("it('ends', async () => { await work() }, 15000)", "it('ends', within(15_000, async () => { await work() }))")), [])
  assert.deepEqual(lostLimits(base, base.replace('15000', '300')), [])
  assert.deepEqual(lostLimits(base, base.replace("'ends'", "'ends on time'")), [])
  assert.deepEqual(lostLimits(base, `${base}\nit('new', async () => { await work() })`), [])
  assert.deepEqual(lostLimits(base, base.replace("'ends'", "'plain'").replace("it('plain', async () => { await work() })", '')), ['removes the 15000 limit of it ends'])
})

test('a real-process test may keep its wall limit, since no fake clock reaches a real process', () => {
  assert.deepEqual(ownLimits("it('ends', async () => { await run() }, 30_000)", 0), [])
  assert.deepEqual(ownLimits('await vi.waitFor(check, { timeout: 5_000 })', 0).map(one => one.rule), ['hands vi.waitFor a wall timeout it never reads'])
})

test('no test in this repo has lost or raised a limit it had on the base', () => {
  assert.deepEqual(lostLimitTests(), [])
})
