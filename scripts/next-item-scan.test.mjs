import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextItemProblems } from './next-item-scan.mjs'

const RUNNER = 'apps/desktop/src/main/task-runner.ts'
const INBOX = 'packages/core/src/bot-inbox.ts'
const runner = extra => ({ path: RUNNER, text: `export function taskRunner() {
  const acquire = (channel) => true
  async function proceed(id) { if (id) await proceed('') }
  async function result(id) { await proceed(id) }
  async function direct(item) { await proceed(item.id) }
  async function run(item) { await result(item.id); await direct(item) }
  function pump(botId) { if (!acquire(botId)) return; return claimNext(botId).then(item => run(item)) }
  return { async lend(botId) { return acquire(botId) }${extra ? `,\n${extra}` : ''} }
}` })
const inbox = extra => ({ path: INBOX, text: `export const INBOX_PRIORITY = { user: 0, bot_reply: 1, bot: 2, scheduled: 3 }
export function nextItem(items) { return items.sort((a, b) => INBOX_PRIORITY[a.kind] - INBOX_PRIORITY[b.kind])[0] }
export function claimNext(botId) { return nextItem([]) }
${extra ?? ''}` })

test('one pump, one claim, one sort passes', () => {
  assert.deepEqual(nextItemProblems([runner(), inbox()]), [])
})

test('claimNext called from a second function fails', () => {
  assert.deepEqual(nextItemProblems([runner('async resume(botId) { return claimNext(botId) }'), inbox()]), [`${RUNNER}:9: claimNext( is called outside pump`])
  assert.deepEqual(nextItemProblems([runner(), inbox(), { path: 'apps/desktop/src/main/standing.ts', text: 'export const tick = (bot) => claimNext(bot)' }]), ['apps/desktop/src/main/standing.ts:1: claimNext( is called outside pump'])
})

test('acquire called outside pump and lend fails', () => {
  assert.deepEqual(nextItemProblems([runner('async report(id) { if (acquire(id)) return id }'), inbox()]), [`${RUNNER}:9: acquire( is called outside pump or lend`])
})

test('a sort by INBOX_PRIORITY outside nextItem fails, in the inbox file or anywhere else', () => {
  assert.deepEqual(nextItemProblems([runner(), inbox('export const ordered = (items) => items.sort((a, b) => INBOX_PRIORITY[a.kind] - INBOX_PRIORITY[b.kind])')]), [`${INBOX}:4: INBOX_PRIORITY is read outside nextItem`])
  assert.deepEqual(nextItemProblems([runner(), inbox(), { path: 'apps/desktop/src/main/rooms.ts', text: "import { INBOX_PRIORITY } from 'core'\nexport const first = (kinds) => kinds.sort((a, b) => INBOX_PRIORITY[a] - INBOX_PRIORITY[b])[0]" }]), ['apps/desktop/src/main/rooms.ts:2: INBOX_PRIORITY is read outside nextItem'])
})

test('a second way to start a run, a result step or a continuation fails', () => {
  assert.deepEqual(nextItemProblems([runner('async again(item) { await run(item) }'), inbox()]), [`${RUNNER}:9: run( is called outside pump`])
  assert.deepEqual(nextItemProblems([runner('async approve(id) { await proceed(id) }'), inbox()]), [`${RUNNER}:9: proceed( is called outside run or proceed or direct or result`])
  assert.deepEqual(nextItemProblems([runner('async report(id) { await result(id) }'), inbox()]), [`${RUNNER}:9: result( is called outside run`])
  assert.deepEqual(nextItemProblems([{ ...runner(), text: runner().text.replace('then(item => run(item))', 'then(item => { void run(item); return run(item) })') }, inbox()]), [`${RUNNER}:7: run( has a second call site`])
})

test('nextItem called outside claimNext fails', () => {
  assert.deepEqual(nextItemProblems([runner(), inbox('export const peek = (items) => nextItem(items)')]), [`${INBOX}:4: nextItem( is called outside claimNext`])
})

test('a busy check between a request and the inbox fails', () => {
  const gate = test => ({ path: 'apps/desktop/src/main/ipc.ts', text: `export function wire(tasks, answering, routineLanes) {\n  const runPrompt = async (request) => {\n    if (${test}) return { ok: false }\n    return tasks.accept(request, 'scheduled')\n  }\n  return runPrompt\n}` })
  for (const test of ['tasks.activeChannels().includes(request.channel)', 'answering.has(request.channel)', 'routineLanes.has(request.channel)'])
    assert.deepEqual(nextItemProblems([runner(), inbox(), gate(test)]), ['apps/desktop/src/main/ipc.ts:3: a busy check stands between a request and the inbox'])
  assert.deepEqual(nextItemProblems([runner(), inbox(), gate('!request.message')]), [])
})

test('test files are not product code', () => {
  assert.deepEqual(nextItemProblems([runner(), inbox(), { path: 'apps/desktop/test/pump-order.test.ts', text: 'claimNext(1); nextItem([])' }]), [])
})
