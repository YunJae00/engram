import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { remaining } from './helpers/fake-clock.js'
import { REPO } from './helpers/repo.js'

const RULE = /reads the real [\w.]+|sleeps on the real setTimeout|polls on the real setInterval|sleeps on node:timers\/promises|waits on a real \d+ ms timer/g
const PRELUDE = `import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeClock, fakeClockEach, within } from '../../../apps/desktop/test/helpers/fake-clock.js'
import { runtimeMs } from '../../../apps/desktop/test/helpers/pinned-runtime.js'
import { held, team } from '../src/team.js'
import { later, stamp } from './helpers/clock.js'
const work = async (): Promise<void> => { await Promise.resolve() }
const nap = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const LIMIT = 500
`
const SHARED = {
  'src/team.ts': 'export const team = (options: { answerMs: number }): Promise<void> => new Promise(done => setTimeout(done, options.answerMs))\nexport const held = (options: { timeoutMs: number }): void => { clearTimeout(setTimeout(() => undefined, options.timeoutMs)) }\n',
  'test/helpers/clock.ts': 'export const later = (): Promise<void> => new Promise(go => setTimeout(go, 15))\nexport const stamp = (): number => Date.now()\n',
}
const dirs: string[] = []

afterAll(async () => { for (const dir of dirs) await rm(dir, { recursive: true, force: true }) })

async function judged(cases: Record<string, string>, realProcess = false): Promise<Record<string, string[]>> {
  await mkdir(join(REPO, 'tmp'), { recursive: true })
  const dir = await mkdtemp(join(REPO, 'tmp', 'clock-guard-'))
  dirs.push(dir)
  await mkdir(join(dir, 'test', 'helpers'), { recursive: true })
  await mkdir(join(dir, 'src'))
  for (const [file, text] of Object.entries(SHARED)) await writeFile(join(dir, file), text)
  for (const [name, text] of Object.entries(cases)) await writeFile(join(dir, 'test', `${name}.test.ts`), PRELUDE + text)
  await writeFile(join(dir, 'vitest.config.mjs'), `export default { test: { include: ['test/*.test.ts'], setupFiles: [${JSON.stringify(join(REPO, 'apps/desktop/test/helpers/fake-clock.ts'))}], testTimeout: 120_000 } }\n`)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST') && key !== 'ENGRAM_REAL_PROCESS_TESTS'))
  await new Promise<void>(done => execFile(process.execPath, [join(REPO, 'node_modules/vitest/vitest.mjs'), 'run', '--root', dir, '--config', join(dir, 'vitest.config.mjs'), '--reporter=json', `--outputFile=${join(dir, 'out.json')}`], { cwd: dir, env: { ...env, ...realProcess ? { ENGRAM_REAL_PROCESS_TESTS: '1' } : {} }, timeout: remaining() }, () => done()))
  const report = JSON.parse(await readFile(join(dir, 'out.json'), 'utf8')) as { testResults: { name: string; message?: string; assertionResults: { status: string; failureMessages: string[] }[] }[] }
  expect(report.testResults).toHaveLength(Object.keys(cases).length)
  return Object.fromEntries(Object.keys(cases).map(name => {
    const file = report.testResults.find(one => one.name.replaceAll('\\', '/').endsWith(`/test/${name}.test.ts`))!
    const failed = file.assertionResults.filter(one => one.status !== 'passed').map(one => one.failureMessages.join('\n'))
    const said = [...failed, ...file.message ? [file.message] : [], ...file.assertionResults.length ? [] : ['no test ran']]
    return [name, [...new Set(said.flatMap(text => text.match(RULE) ?? [`unexpected: ${text.slice(0, 200)}`]))].sort()]
  }))
}

const PERF = 'const started = performance.now(); await work(); const took = performance.now() - started; expect(took).toBeLessThan(LIMIT)'
const DATE = 'const began = Date.now(); await work(); const spent = Date.now() - began; expect(spent).toBeLessThan(LIMIT)'
const MARGINS: [string, string, string][] = [['perf', PERF, 'reads the real performance.now'], ['date', DATE, 'reads the real Date']]
const INSTALLS: [string, string][] = [['vi', 'vi.useFakeTimers()'], ['helper', 'fakeClock()'], ['listed', "vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })"]]

const REAL = 'vi.useRealTimers(); '

it('the five arrangements reviewers reproduced are judged on the clock that really ran: a margin on the real clock is named, and the same margin is not when it ran on a fake clock', async () => {
  expect(await judged({
    'deferred-install-date': `it('measures before the deferred install lands', async () => { ${REAL}void Promise.resolve().then(() => vi.useFakeTimers()); const began = Date.now(); const spent = Date.now() - began; expect(spent).toBeLessThan(LIMIT); await work(); expect(vi.isFakeTimers()).toBe(true) })`,
    'deferred-install-perf': `it('measures before the deferred install lands', async () => { ${REAL}setImmediate(() => vi.useFakeTimers()); ${PERF} })`,
    'deferred-install-on-the-fake-clock': `it('measures on the clock every test starts on', async () => { void Promise.resolve().then(() => vi.useFakeTimers()); const began = Date.now(); const spent = Date.now() - began; await work(); expect(spent).toBe(0); expect(vi.isFakeTimers()).toBe(true) })`,
    'before-all-then-real': `describe('one clock for all', () => {\n  beforeAll(() => { vi.useFakeTimers() })\n  it('measures on the fake clock', async () => { ${PERF}; ${DATE}; expect(took + spent).toBe(0) })\n  it('leaves it real', () => { vi.useRealTimers() })\n})`,
    'before-all-then-real-then-measured': `describe('one clock for all', () => {\n  beforeAll(() => { vi.useFakeTimers() })\n  it('measures on the fake clock', async () => { ${PERF} })\n  it('leaves it real and measures', async () => { vi.useRealTimers(); ${PERF} })\n})`,
    'perf-after-real': `it('switches', async () => { vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(5); vi.useRealTimers(); ${PERF} })`,
    'date-after-real': `it('switches', async () => { vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(5); vi.useRealTimers(); ${DATE} })`,
    'real-before-faked': `it('real', async () => { ${REAL}${PERF} })\nit('faked', async () => { vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(5) })`,
    'real-after-faked': `it('faked', async () => { vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(5) })\nit('real', async () => { ${REAL}${PERF} })`,
    'real-in-a-hook-beside-faked': `describe('faked', () => {\n  it('faked', async () => { vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(5) })\n})\ndescribe('real', () => {\n  beforeEach(() => { vi.useRealTimers() })\n  it('real', async () => { ${PERF} })\n})`,
    'beside-faked-on-the-fake-clock': `it('faked', async () => { vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(5) })\nit('starts on the fake clock again', async () => { ${PERF}; expect(took).toBe(0) })`,
  })).toEqual({
    'deferred-install-date': ['reads the real Date'],
    'deferred-install-perf': ['reads the real performance.now'],
    'deferred-install-on-the-fake-clock': [],
    'before-all-then-real': [],
    'before-all-then-real-then-measured': ['reads the real performance.now'],
    'perf-after-real': ['reads the real performance.now'],
    'date-after-real': ['reads the real Date'],
    'real-before-faked': ['reads the real performance.now'],
    'real-after-faked': ['reads the real performance.now'],
    'real-in-a-hook-beside-faked': ['reads the real performance.now'],
    'beside-faked-on-the-fake-clock': [],
  })
})

it('a margin is judged where it runs however the fake clock was installed and restored: in the test, a hook, a helper or a nested group; a test starts on the fake clock again whatever the one before it left', async () => {
  const cases: Record<string, string> = {}, expected: Record<string, string[]> = {}
  for (const [margin, text, rule] of MARGINS) for (const [how, install] of INSTALLS) {
    const add = (name: string, body: string, named: boolean) => { cases[`${name}-${how}-${margin}`] = body; expected[`${name}-${how}-${margin}`] = named ? [rule] : [] }
    add('switches', `it('switches', async () => { ${install}; await vi.advanceTimersByTimeAsync(5); vi.useRealTimers(); ${text} })`, true)
    add('switches-twice', `it('switches twice', async () => { ${install}; vi.useRealTimers(); ${install}; ${text} })`, false)
    add('ends-real', `it('ends real', async () => { ${install}; ${text}; vi.useRealTimers() })`, false)
    add('cleans-up', `it('cleans up', async () => { ${install}; try { ${text} } finally { vi.useRealTimers() } })`, false)
    add('restores-in-helper', `const back = () => { vi.useRealTimers() }\nit('switches in a helper', async () => { ${install}; back(); ${text} })`, true)
    add('measures-twice', `const quick = async () => { ${text} }\nit('measures twice', async () => { ${install}; await quick(); vi.useRealTimers(); await quick() })`, true)
    add('measures-once', `const quick = async () => { ${text} }\nit('measures once', async () => { ${install}; await quick(); vi.useRealTimers() })`, false)
    add('each-and-each', `beforeEach(() => { ${install} })\nafterEach(() => { vi.useRealTimers() })\nit('one', async () => { ${text} })\nit('two', async () => { ${text} })`, false)
    add('all-and-all', `beforeAll(() => { ${install} })\nafterAll(() => { vi.useRealTimers() })\nit('one', async () => { ${text} })\nit('two', async () => { ${text} })`, false)
    add('all-and-each', `beforeAll(() => { ${install} })\nafterEach(() => { vi.useRealTimers() })\nit('one', async () => { ${text} })\nit('two', async () => { ${text} })`, false)
    add('each-restores-first', `beforeEach(() => { ${install}; vi.useRealTimers() })\nit('one', async () => { ${text} })`, true)
    add('bare-then-two', `${install}\nafterEach(() => { vi.useRealTimers() })\nit('one', async () => { ${text} })\nit('two', async () => { ${text} })`, false)
    add('left-real-for-next', `beforeAll(() => { ${install} })\nit('leaves it real', () => { vi.useRealTimers() })\nit('next', async () => { ${text} })`, false)
    add('left-real-in-the-test', `beforeAll(() => { ${install} })\nit('leaves it real and measures', async () => { vi.useRealTimers(); await work(); ${text} })`, true)
    add('inner-restores', `beforeEach(() => { ${install} })\ndescribe('inner', () => {\n  beforeEach(() => { vi.useRealTimers() })\n  it('real', async () => { ${text} })\n})`, true)
    add('sibling-restores', `describe('faked', () => {\n  beforeEach(() => { ${install} })\n  it('measures', async () => { ${text} })\n})\ndescribe('real', () => {\n  beforeEach(() => { ${install}; vi.useRealTimers() })\n  it('plain', () => { expect(1).toBe(1) })\n})`, false)
    add('beside-real-group', `describe('on the fake clock', () => {\n  beforeEach(() => { ${install} })\n  it('faked', async () => { await vi.advanceTimersByTimeAsync(5) })\n})\ndescribe('beside it', () => {\n  beforeEach(() => { vi.useRealTimers() })\n  it('real', async () => { ${text} })\n})`, true)
  }
  expect(await judged(cases)).toEqual(expected)
})

it('a real margin is named however its two readings are held, also in an object field or behind a helper of another file, and the same readings on a fake clock, or stored as a stamp on the clock a test starts on, are not', async () => {
  const held: [string, string, string][] = [
    ['two-names', 'const t0 = performance.now(); await work(); const t1 = performance.now(); expect(t1 - t0).toBeLessThan(LIMIT)', 'reads the real performance.now'],
    ['assigned-later', 'let from: number; from = Date.now(); await work(); const now = Date.now(); const took = now - from; expect(took).toBeLessThan(LIMIT)', 'reads the real Date'],
    ['time-left', 'const end = Date.now() + 500; await work(); expect(end - Date.now()).toBeGreaterThan(0)', 'reads the real Date'],
    ['date-objects', 'const from = new Date(); await work(); expect(new Date().getTime() - from.getTime()).toBeLessThan(LIMIT)', 'reads the real Date'],
    ['now-helper', 'const now = () => performance.now(), from = now(); await work(); expect(Math.round(now() - from)).toBeLessThan(LIMIT)', 'reads the real performance.now'],
    ['against-a-stamp', 'const visit = { at: 1_000 }; expect(Math.abs(visit.at - (Date.now() - 86_400_000))).toBeGreaterThan(5_000)', 'reads the real Date'],
    ['deadline', 'const end = Date.now() + 500; await work(); const now = Date.now(); if (now > end) throw new Error()', 'reads the real Date'],
    ['matcher-offset', 'const t0 = performance.now(); await work(); const t1 = performance.now(); expect(t1).toBeLessThan(t0 + 500)', 'reads the real performance.now'],
    ['object-fields', 'const a = { t: Date.now() }; await work(); const b = { t: Date.now() }; expect(b.t - a.t).toBeLessThan(LIMIT)', 'reads the real Date'],
    ['other-file', 'const from = stamp(); await work(); expect(stamp() - from).toBeLessThan(LIMIT)', 'reads the real Date'],
    ['computed', "const clock = performance, key = 'now' as const, from = clock[key](); await work(); expect(clock[key]() - from).toBeLessThan(LIMIT)", 'reads the real performance.now'],
    ['mapped', 'const [from] = [0].map(Date.now); await work(); expect([0].map(Date.now)[0]! - from!).toBeLessThan(LIMIT)', 'reads the real Date'],
    ['date-text', 'const from = Date.parse(Date()); await work(); expect(Date.parse(Date()) - from).toBeLessThan(LIMIT * 3)', 'reads the real Date'],
    ['stamp-only', 'const row = { at: Date.now(), soon: new Date().toISOString() }; expect(row.at).toBeGreaterThan(0)', 'reads the real Date'],
  ]
  const cases: Record<string, string> = {}, expected: Record<string, string[]> = {}
  for (const [name, text, rule] of held) {
    cases[`${name}-real`] = `it('real', async () => { ${REAL}${text} })`
    cases[`${name}-as-started`] = `it('as started', async () => { ${text} })`
    cases[`${name}-faked`] = `it('faked', async () => { vi.useFakeTimers(); ${text} })`
    cases[`${name}-switched`] = `it('switched', async () => { fakeClock(); vi.useRealTimers(); ${text} })`
    Object.assign(expected, { [`${name}-real`]: [rule], [`${name}-as-started`]: [], [`${name}-faked`]: [], [`${name}-switched`]: [rule] })
  }
  const hrtime = 'const from = process.hrtime.bigint(); await work(); expect(Number(process.hrtime.bigint() - from)).toBeLessThan(5e8)'
  Object.assign(cases, { 'hrtime-as-started': `it('as started', async () => { ${hrtime} })`, 'hrtime-faked': `it('faked', async () => { vi.useFakeTimers(); ${hrtime} })` })
  Object.assign(expected, { 'hrtime-as-started': ['reads the real process.hrtime'], 'hrtime-faked': [] })
  expect(await judged(cases)).toEqual(expected)
})

it('a real sleep, poll or product window is named, also through a helper, a timeout kept from before the fake or a clock the fake leaves real; a wait on the clock a test starts on, a zero tick and a limit held by within pass', async () => {
  expect(await judged({
    sleep: `it('rests', async () => { ${REAL}await new Promise(done => setTimeout(done, 40)) })`,
    'sleep-after-real': "it('rests', async () => { vi.useFakeTimers(); vi.useRealTimers(); await new Promise(go => setTimeout(go, 30)) })",
    'sleep-in-hook': "afterEach(async () => { vi.useRealTimers(); await new Promise(go => setTimeout(go, 30)) })\nit('works', async () => { await work() })",
    'sleep-through-helper': `it('rests', async () => { ${REAL}await later() })`,
    'sleep-beside-faked': `it('faked', async () => { await nap(80) })\nit('real', async () => { ${REAL}await nap(80) })`,
    'sleep-kept-timeout': "it('follows', async () => { vi.useRealTimers(); const realTimeout = globalThis.setTimeout; vi.useFakeTimers(); await new Promise(done => realTimeout(done, 50)) })",
    'sleep-date-only-fake': "it('loads', async () => { vi.useFakeTimers({ now: 86_400_000, toFake: ['Date'] }); await new Promise(done => setTimeout(done, 5)) })",
    nap: "import { setTimeout as rest } from 'node:timers/promises'\nit('rests', async () => { await rest(40) })",
    poll: "it('polls', async () => { let seen = 0; const id = setInterval(() => { seen++ }, 5); await work(); clearInterval(id); expect(seen).toBe(0) })",
    'poll-after-real': "it('polls', async () => { vi.useRealTimers(); const id = setInterval(() => undefined, 5); clearInterval(id) })",
    window: `it('bounds', async () => { ${REAL}await team({ answerMs: 60 }) })`,
    'window-beside-faked': `it('faked', async () => { await team({ answerMs: 60 }) })\nit('real', async () => { ${REAL}await team({ answerMs: 60 }) })`,
    'perf-left-real': `it('is quick', async () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); ${PERF} })`,
    'date-left-real': `it('is quick', async () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); ${DATE} })`,
    'within-left': `it('holds a limit', within(500, async () => { vi.useRealTimers(); ${PERF} }))`,
    'deadline-loop': `it('ends', async () => { ${REAL}for (const until = Date.now() + 5; Date.now() <= until;) await work() })`,
    'started-deadline-loop': "it('ends', async () => { for (const until = Date.now() + 5; Date.now() <= until;) await nap(1) })",
    tick: "it('yields', async () => { await new Promise(next => setTimeout(next, 0)); await new Promise(next => setTimeout(next)); await new Promise(next => setImmediate(next)) })",
    'started-sleep': "it('takes the window', async () => { const started = performance.now(), from = Date.now(); await nap(50); await later(); expect(performance.now() - started).toBe(65); expect(Date.now() - from).toBe(65) })",
    'started-window': "it('bounds', async () => { const from = Date.now(); await team({ answerMs: 60 }); expect(Date.now() - from).toBe(60) })",
    'zero-window': `it('bounds', async () => { ${REAL}await team({ answerMs: 0 }) })`,
    'unfired-window': `it('keeps a guard it never reaches', () => { ${REAL}held({ timeoutMs: 250 }) })`,
    'spied-timeout': "it('arms', () => { vi.useFakeTimers(); vi.spyOn(globalThis, 'setTimeout'); setTimeout(() => undefined, 600_000); expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 600_000) })",
    'within-limit': "it('ends in time', within(15_000, async () => { await nap(1_100); await work() }))",
    'waited-for': "it('waits by turns', async () => { let seen = 0; setImmediate(() => { seen = 3 }); await vi.waitFor(() => expect(seen).toBe(3)) })",
  })).toEqual({
    sleep: ['sleeps on the real setTimeout'],
    'sleep-after-real': ['sleeps on the real setTimeout'],
    'sleep-in-hook': ['sleeps on the real setTimeout'],
    'sleep-through-helper': ['sleeps on the real setTimeout'],
    'sleep-beside-faked': ['sleeps on the real setTimeout'],
    'sleep-kept-timeout': ['sleeps on the real setTimeout'],
    'sleep-date-only-fake': ['sleeps on the real setTimeout'],
    nap: ['sleeps on node:timers/promises'],
    poll: ['polls on the real setInterval'],
    'poll-after-real': ['polls on the real setInterval'],
    window: ['waits on a real 60 ms timer'],
    'window-beside-faked': ['waits on a real 60 ms timer'],
    'perf-left-real': ['reads the real performance.now'],
    'date-left-real': ['reads the real Date'],
    'within-left': ['reads the real performance.now'],
    'deadline-loop': ['reads the real Date'],
    'started-deadline-loop': [],
    tick: [],
    'started-sleep': [],
    'started-window': [],
    'zero-window': [],
    'unfired-window': [],
    'spied-timeout': [],
    'within-limit': [],
    'waited-for': [],
  })
})

it('a real-process test keeps its real waits and its Date stamps, and its code reads a measuring clock only in a file that takes a bound through runtimeMs', async () => {
  expect(await judged({
    raced: `it('is quick', async () => { ${PERF} })`,
    'raced-hrtime': "it('is quick', async () => { const from = process.hrtime.bigint(); await work(); expect(Number(process.hrtime.bigint() - from)).toBeLessThan(5e8) })",
    allowed: "it('is quick', async () => { const started = performance.now(); await work(); expect(performance.now() - started).toBeLessThan(runtimeMs(900)) })",
    'allowed-beside-raced': `it('is quick', async () => { const started = performance.now(); await work(); expect(performance.now() - started).toBeLessThan(runtimeMs(900)) })\nit('races', async () => { ${PERF} })`,
    stamps: "it('orders its stamps', async () => { const before = Date.now(); await work(); expect(new Date().getTime()).toBeGreaterThanOrEqual(before) })",
    waits: "it('waits on the process', async () => { await nap(20); const id = setInterval(() => undefined, 5); await later(); clearInterval(id); await team({ answerMs: 20 }) })",
  }, true)).toEqual({
    raced: ['reads the real performance.now'],
    'raced-hrtime': ['reads the real process.hrtime'],
    allowed: [],
    'allowed-beside-raced': [],
    stamps: [],
    waits: [],
  })
})
