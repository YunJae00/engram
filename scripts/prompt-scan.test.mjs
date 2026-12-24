import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, win32 } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { derive, scan } from './prompt-scan.mjs'
import { repoPath } from './repo-path.mjs'

const CORE = 'packages/core/src'
const MAIN = 'apps/desktop/src/main'

function project(files, ledger) {
  const root = mkdtempSync(join(tmpdir(), 'prompt-scan-'))
  for (const [file, text] of Object.entries({ ...files, ...(ledger ? { 'scripts/prompt-ledger.json': JSON.stringify(ledger) } : {}) })) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return root
}
const errorsOf = (files, ledger) => scan(project(files, ledger)).errors

const CAUGHT = {
  [`${CORE}/rx.ts`]: `export const isYes = (text: string): boolean => /^네$/.test(text)\n`,
  [`${CORE}/words.ts`]: `export const WORD = '취소'\n`,
  [`${CORE}/ctor.ts`]: `import { WORD } from './words.js'\nconst RE = new RegExp(WORD)\nexport const cancels = (text: string): boolean => RE.test(text)\n`,
  [`${CORE}/list.ts`]: `const LIST = ['안녕', '반가워']\nexport const greets = (text: string): boolean => LIST.some(w => text.includes(w))\n`,
  [`${CORE}/spread.ts`]: `const A = ['사과']\nconst B = ['배']\nconst BOTH = [...A, ...B]\nexport const fruit = (text: string): boolean => BOTH.includes(text)\n`,
  [`${CORE}/set.ts`]: `const STOP = new Set('은 는 이 가'.split(' '))\nexport const stop = (word: string): boolean => STOP.has(word)\n`,
  [`${CORE}/table.ts`]: `const TABLE: Record<string, string> = { 월: 'mon', 화: 'tue' }\nexport const day = (word: string): string | undefined => TABLE[word]\n`,
  [`${CORE}/switch.ts`]: `export function mood(text: string): number {\n  switch (text) {\n    case '좋아': return 1\n    case '싫어': return -1\n    default: return 0\n  }\n}\n`,
  [`${CORE}/fn.ts`]: `function words(): string[] { return ['예', '아니오'] }\nexport const answers = (text: string): boolean => words().includes(text)\n`,
  [`${CORE}/chain.ts`]: `const C0 = ['멈춰']\n${Array.from({ length: 10 }, (_, i) => `const C${i + 1} = C${i}`).join('\n')}\nexport const halts = (text: string): boolean => C10.includes(text)\n`,
  [`${CORE}/press-guard.ts`]: `export const commits = (label: string): boolean => /보내기|전송/.test(label)\n`,
  [`${CORE}/company-tools.ts`]: `export const isHireAsk = (m: string): boolean => /채용/.test(m)\nexport const staffed = (m: string): boolean => m.includes('팀원')\n`,
}

test('caught: every way a Korean value reaches a match', () => {
  const { matching } = derive(project(CAUGHT))
  const hits = Object.fromEntries(Object.entries(matching).map(([key, entry]) => [key.replace(`${CORE}/`, ''), [entry.hits, entry.against]]))
  assert.deepEqual(hits, {
    'rx.ts#isYes': [1, ['text']],
    'ctor.ts#RE': [1, []],
    'ctor.ts#cancels': [1, ['text']],
    'list.ts#greets': [1, ['text']],
    'spread.ts#fruit': [1, ['text']],
    'set.ts#stop': [1, ['word']],
    'table.ts#day': [1, ['word']],
    'switch.ts#mood': [2, ['text']],
    'fn.ts#answers': [1, ['text']],
    'chain.ts#halts': [1, ['text']],
    'press-guard.ts#commits': [1, ['label']],
    'company-tools.ts#isHireAsk': [1, ['m']],
    'company-tools.ts#staffed': [1, ['m']],
  })
})

test('ledger totals by class and by owner', () => {
  const root = project(CAUGHT, {})
  assert.deepEqual(scan(root, true).errors, [])
  const totals = {}
  for (const entry of Object.values(JSON.parse(readFileSync(join(root, 'scripts/prompt-ledger.json'), 'utf8')).matching))
    for (const name of [`class ${entry.class}`, `owner ${entry.owner}`]) totals[name] = (totals[name] ?? 0) + entry.hits
  assert.deepEqual(totals, { 'class debt': 11, 'owner step3-pgen-e': 11, 'class gate': 1, 'owner none': 1, 'class owned': 2, 'owner step3-9': 1, 'owner step3-10': 1 })
  assert.deepEqual(scan(root).errors, [])
})

test('not caught: Korean text that is never matched', () => {
  const { matching } = derive(project({
    [`${CORE}/hello.ts`]: `export const hello = (): string => '안녕하세요'\n`,
    [`${CORE}/joined.ts`]: `const PARTS = ['하나', '둘']\nexport const message = (): string => \`목록: \${PARTS.join(', ')}\`\n`,
    [`${CORE}/catalog.ts`]: `const CATALOG = { greet: '안녕', bye: '잘가' }\nexport const greet = (): string => CATALOG['greet'] + CATALOG.bye\n`,
    [`${CORE}/length.ts`]: `const KO = ['가', '나', '다']\nexport const three = (): boolean => KO.length === 3\n`,
  }))
  assert.deepEqual(matching, {})
})

test('a mixed file with Korean text and ordinary matching passes with no entry', () => {
  assert.deepEqual(errorsOf({
    [`${CORE}/mixed.ts`]: [
      `const ENGLISH = ['yes', 'sure']`,
      `export const sentence = (): string => '작업을 마쳤어요.'`,
      `export const pick = (rows: { id: string }[], wanted: string) => rows.filter(row => row.id === wanted)`,
      `export const finds = (name: string, query: string): boolean => name.includes(query)`,
      `export const agrees = (text: string): boolean => ENGLISH.includes(text)`,
    ].join('\n'),
  }), [])
})

const SENTENCE = 'this is a long sentence written for the model to read '.repeat(4)
const DATES = {
  [`${CORE}/parsers.ts`]: `export function readDate(text: string): string | undefined {\n  return text.match(/(\\d+)월 (\\d+)일/)?.[0]\n}\n`,
  [`${CORE}/notes.ts`]: `export const NOTE = '${SENTENCE}'\n`,
  [`${MAIN}/page.ts`]: `import { readDate } from '../../../../${CORE}/parsers.js'\nexport const pageDate = (page: { text: string }) => readDate(page.text)\n`,
}
const ledger = (patch = {}) => ({
  matching: { [`${CORE}/parsers.ts#readDate`]: { hits: 1, class: 'parse', against: [`${MAIN}/page.ts#pageDate(page.text)`, 'text'], owner: 'none', ...patch } },
  prose: { [`${CORE}/notes.ts`]: { prose: SENTENCE.length, owner: 'step3-pgen-d' } },
  calls: {},
})

test('a parse matcher read by its caller passes with its ledger', () => {
  assert.deepEqual(errorsOf(DATES, ledger()), [])
})

test('a changed input is seen as against changed', () => {
  const variants = [
    { [`${MAIN}/page.ts`]: `import { readDate } from '../../../../${CORE}/parsers.js'\nexport const pageDate = (ask: { message: string }) => readDate(ask.message)\n` },
    { [`${MAIN}/other.ts`]: `import { readDate } from '../../../../${CORE}/parsers.js'\nexport const otherDate = (title: string) => readDate(title)\n` },
    { [`${CORE}/parsers.ts`]: `export function readDate(text: string): string | undefined {\n  const other = text.trim()\n  return other.match(/(\\d+)월 (\\d+)일/)?.[0]\n}\n` },
  ]
  for (const variant of variants) {
    const errors = errorsOf({ ...DATES, ...variant }, ledger())
    assert.equal(errors.length, 1, errors.join('\n'))
    assert.match(errors[0], /readDate: against changed/)
  }
})

test('ledger rules fail', () => {
  const cases = [
    [ledger({ owner: undefined }), /no owner/],
    [ledger({ class: 'debt', owner: 'step3-99' }), /unknown owner step3-99/],
    [ledger({ class: 'gate' }), /a gate entry outside the gate files/],
    [ledger({ hits: 2 }), /hits 1, ledger says 2/],
    [{ ...ledger(), prose: { [`${CORE}/notes.ts`]: { prose: 1, owner: 'step3-pgen-d' } } }, /notes\.ts: \d+ prose chars, ledger says 1/],
    [{ ...ledger(), prose: {} }, /notes\.ts: \d+ prose chars and no ledger entry/],
    [{ ...ledger(), matching: {} }, /readDate: 1 Korean match hits and no ledger entry/],
  ]
  for (const [broken, message] of cases) assert.match(errorsOf(DATES, broken).join('\n'), message)
})

const CALLS = {
  [`${CORE}/engine/types.ts`]: [
    `export interface EngineJobInput { prompt: string }`,
    `export interface Engine { id: string; run(job: EngineJobInput): AsyncIterable<string>; quick?(prompt: string): Promise<string> }`,
    `export async function collectResult(engine: Engine, job: EngineJobInput): Promise<string> {`,
    `  let out = ''`,
    `  for await (const part of engine.run(job)) out += part`,
    `  return out`,
    `}`,
  ].join('\n'),
  [`${CORE}/agent-loop.ts`]: `export async function runAgentLoop(task: string): Promise<string> { return task }\n`,
  [`${CORE}/use.ts`]: [
    `import { collectResult, type Engine } from './engine/types.js'`,
    `interface Tool { name: string; run(args: Record<string, unknown>): Promise<string> }`,
    `export const collected = (engine: Engine) => collectResult(engine, { prompt: 'x' })`,
    `export const ran = (engine: Engine) => engine.run({ prompt: 'x' })`,
    `export const used = (tool: Tool) => tool.run({})`,
  ].join('\n'),
  [`${MAIN}/decide.ts`]: `import { runAgentLoop } from '../../../../packages/core/src/agent-loop.js'\nexport const decided = () => runAgentLoop('page')\n`,
}
const CALL_KEYS = [`${MAIN}/decide.ts#decided`, `${CORE}/engine/types.ts#collectResult`, `${CORE}/use.ts#collected`, `${CORE}/use.ts#ran`]
const callLedger = keys => ({ matching: {}, prose: {}, calls: Object.fromEntries(keys.map(key => [key, { calls: 1, owner: 'step3-pgen-d' }])) })

test('model call sites need a calls entry; a tool run is not one', () => {
  assert.deepEqual(Object.keys(derive(project(CALLS)).calls).sort(), CALL_KEYS)
  assert.deepEqual(errorsOf(CALLS, callLedger(CALL_KEYS)), [])
  for (const key of CALL_KEYS) assert.deepEqual(errorsOf(CALLS, callLedger(CALL_KEYS.filter(other => other !== key))), [`calls ${key}: 1 model calls and no ledger entry`])
})

test('the company lane is gone: the ledger has no entry owned by step3-9', () => {
  const ledger = JSON.parse(readFileSync(new URL('./prompt-ledger.json', import.meta.url), 'utf8'))
  const owned = Object.values(ledger).flatMap(section => Object.entries(section)).filter(([, entry]) => entry.owner === 'step3-9').map(([key]) => key)
  assert.deepEqual(owned, [])
})

test('the desktop text is gone: no entry is owned by step3-pgen-f, and desktop-outcome holds only parse entries that read a control\'s name', () => {
  const ledger = JSON.parse(readFileSync(new URL('./prompt-ledger.json', import.meta.url), 'utf8'))
  const owned = Object.values(ledger).flatMap(section => Object.entries(section)).filter(([, entry]) => entry.owner === 'step3-pgen-f').map(([key]) => key)
  assert.deepEqual(owned, [])
  const outcome = Object.entries(ledger.matching).filter(([key]) => key.startsWith('apps/desktop/src/main/desktop-outcome.ts#'))
  assert.deepEqual(outcome.map(([key, entry]) => [key.split('#')[1], entry.class, entry.owner]), [['SEARCH', 'parse', 'none'], ['focusedField', 'parse', 'none'], ['textCheck', 'parse', 'none']])
  assert.deepEqual([...new Set(outcome.flatMap(([, entry]) => entry.against))].sort(), ["field.name ?? ''", "setField.name ?? ''"])
})

test('the stop line has one language rule beside the stop catalog, and no caller tests the script itself', () => {
  const { matching } = JSON.parse(readFileSync(new URL('./prompt-ledger.json', import.meta.url), 'utf8'))
  assert.deepEqual(matching['apps/desktop/src/main/locale/stop-words.ts#stopAsked'], { hits: 1, class: 'gate', against: ['apps/desktop/src/main/aside-ipc.ts#registerAsideIpc(text)', 'apps/desktop/src/main/room-talk.ts#roomTalk(said.message)', 'apps/desktop/src/main/runner.ts#runCase(next.text)', 'apps/desktop/src/main/task-runner.ts#taskRunner(request.message)', 'text'], owner: 'none' })
  assert.deepEqual(matching['apps/desktop/src/main/locale/stop-words.ts#stopLineIn'], { hits: 1, class: 'gate', against: ['text'], owner: 'none' })
  assert.deepEqual(Object.keys(matching).filter(key => key.startsWith('apps/desktop/src/main/aside-ipc.ts#') || key.startsWith('apps/desktop/src/main/runner.ts#')), [])
})

test('memory and the title read no words: bot-memory.ts and the title have no matching entry', () => {
  const { matching } = JSON.parse(readFileSync(new URL('./prompt-ledger.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(matching).filter(key => key.startsWith('packages/core/src/bot-memory.ts#')), [])
  assert.deepEqual(Object.keys(matching).filter(key => key.startsWith('apps/desktop/src/main/bot-title.ts#') || key.endsWith('#saysSubject')), [])
})

test('the brief and the digest read a written field, not a phrase list', () => {
  const { matching } = JSON.parse(readFileSync(new URL('./prompt-ledger.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(matching).filter(key => key.startsWith('packages/core/src/jobs/')), [])
})

test('no ask is keyed by a word list: repeat.ts is gone with the card it served', () => {
  const { matching } = JSON.parse(readFileSync(new URL('./prompt-ledger.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(matching).filter(key => key.startsWith('packages/core/src/repeat.ts#')), [])
})

test('options come only from ask_person and the model writes its own note: ask.ts and the note host step read no words', () => {
  const { matching } = JSON.parse(readFileSync(new URL('./prompt-ledger.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(matching).filter(key => key.startsWith('packages/core/src/ask.ts#') || /search-template\.ts#(asksForNote|noteTitleFor|WRITE_WORDS|ASK_TAIL)$/.test(key)), [])
})

test('the news period is the model\'s period argument: no period words are read from the ask, and navigationTools reads the query once', () => {
  const { matching } = JSON.parse(readFileSync(new URL('./prompt-ledger.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(matching).filter(key => /search-template\.ts#(NEWS_ASK|PERIODS|newsPeriod)$/.test(key)), [])
  assert.equal(matching['packages/core/src/bot-navigation-tools.ts#navigationTools'].hits, 1)
})

test('repo paths are posix and the same whichever slash a file arrives with', () => {
  for (const file of ['C:\\repo\\packages\\core\\src\\a.ts', 'C:/repo/packages/core/src/a.ts', 'C:\\repo/packages\\core/src/a.ts']) {
    assert.equal(repoPath('C:\\repo', file, win32), 'packages/core/src/a.ts')
  }
  assert.equal(repoPath('/repo', '/repo/packages/core/src/a.ts', posix), 'packages/core/src/a.ts')
})

test('scans compare files only through repoPath', () => {
  const scripts = dirname(fileURLToPath(import.meta.url))
  const raw = readdirSync(scripts).filter(name => /-scan\.mjs$/.test(name))
    .filter(name => /\brelative\b[^\n]*from 'node:path'|(?<!repoPath\([^\n]*)\.fileName\b|replaceAll\('\\\\'/.test(readFileSync(join(scripts, name), 'utf8')))
  assert.deepEqual(raw, [])
})
