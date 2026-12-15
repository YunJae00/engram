import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { anyClockWaits, anyClockWaitTests, lostLimits, lostLimitTests, ownLimits, ownLimitTests, realProcess, TEST_TIMEOUT_MS } from './clocked-tests.mjs'

const scan = (files, name) => anyClockWaits(`/r/test/${name}`, file => files[file.replaceAll('\\', '/')])

test('a test that polls with a stock poller is named on any clock, also through a helper it imports; a turn-based wait and a quoted poller pass', () => {
  const files = {
    '/r/test/stock-poll.test.ts': 'await expect.poll(() => rows.length).toBe(3)',
    '/r/test/until.test.ts': 'await vi.waitUntil(() => rows.length === 3)',
    '/r/test/faked-poll.test.ts': 'vi.useFakeTimers()\nawait expect . poll(() => rows.length).toBe(3)',
    '/r/test/through.test.ts': "import { seen } from './helpers/seen.js'\nawait seen()",
    '/r/test/helpers/seen.ts': 'export const seen = () => vi.waitUntil(() => rows.length === 3)',
    '/r/test/wait.test.ts': 'await vi.waitFor(() => expect(rows).toHaveLength(3))',
    '/r/test/quoted.test.ts': "expect(source).not.toMatch(/expect\\.poll\\(|vi\\.waitUntil\\(/)\nexpect(text).toBe('await vi.waitUntil(() => done)')",
  }
  assert.deepEqual(Object.fromEntries(Object.keys(files).filter(file => file.endsWith('.test.ts')).map(file => [file.slice(8, -8), scan(files, file.slice(8))])), {
    'stock-poll': ['polls with expect.poll'],
    until: ['polls with vi.waitUntil'],
    'faked-poll': ['polls with expect.poll'],
    through: ['polls with vi.waitUntil'],
    wait: [],
    quoted: [],
  })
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

test('a test that starts or signals a real process is told apart by what it imports and calls, and a fixed wall timeout on its real work is named', () => {
  const files = {
    '/r/test/spawned.test.ts': "import { spawnSync } from 'node:child_process'\nconst run = spawnSync('node', ['-v'], { timeout: remaining() })\nawait new Promise(done => setTimeout(done, 300))",
    '/r/test/killed.test.ts': "import { start } from '../src/start.js'\nconst child = start()\nprocess.kill(child.pid!)\nawait new Promise(done => setTimeout(done, 300))",
    '/r/test/capped.test.ts': "import { spawnSync } from 'node:child_process'\nspawnSync('node', ['-v'], { timeout: 15_000 })",
    '/r/test/served.test.ts': "import { createServer } from 'node:http'\nawait new Promise(done => setTimeout(done, 20))",
    '/r/test/stubbed.test.ts': "import { spawn } from 'node:child_process'\nvi.mock('node:child_process', () => ({ spawn: vi.fn() }))\nconst row = { timeout: 15_000 }",
    '/r/test/own-pid.test.ts': 'const lock = `${dir}/bots.json.${process.pid}.tmp`',
  }
  const read = file => files[file.replaceAll('\\', '/')]
  assert.deepEqual(Object.keys(files).filter(file => realProcess(file, read)).map(file => file.slice(8, -8)), ['spawned', 'killed', 'capped', 'served'])
  assert.deepEqual(Object.fromEntries(Object.keys(files).map(file => [file.slice(8, -8), scan(files, file.slice(8))])), { spawned: [], killed: [], capped: ['kills real work at a fixed wall timeout'], served: [], stubbed: [], 'own-pid': [] })
})

test('an imported shared fixture is read with Windows-style paths and CRLF text', () => {
  const root = join('/r', 'test')
  const key = file => file.replaceAll('/', '\\')
  const files = {
    [key(join(root, 'market.test.ts'))]: "import { quote } from './shared-fixture.js'\r\nit('checks a quote', async () => { await quote() })",
    [key(join(root, 'shared-fixture.ts'))]: 'export const quote = () => vi.waitFor(() => expect(rows).toHaveLength(3))\r\n',
  }
  const read = file => files[key(file)]
  assert.deepEqual(anyClockWaits(join(root, 'market.test.ts'), read), [])
  files[key(join(root, 'shared-fixture.ts'))] = 'export const quote = () => expect.poll(() => rows.length).toBe(3)\r\n'
  assert.deepEqual(anyClockWaits(join(root, 'market.test.ts'), read), ['polls with expect.poll'])
})

test('no test in this repo polls with a stock poller, caps real work at a fixed wall timeout or steps the fake clock until file work ends', () => {
  assert.deepEqual(anyClockWaitTests(), [])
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
