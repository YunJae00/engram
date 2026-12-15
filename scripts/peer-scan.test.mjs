import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { peerProblems } from './peer-scan.mjs'

const TEAM = 'apps/desktop/src/main/team-runner.ts', TOOLS = 'packages/core/src/company-tools.ts', TASKS = 'packages/core/src/delegated-tasks.ts'
const read = path => ({ path, text: readFileSync(join(import.meta.dirname, '..', path), 'utf8') })

test('the product code as it is passes', () => {
  assert.deepEqual(peerProblems([read(TEAM), read(TOOLS), read(TASKS), read('packages/core/src/bot-inbox.ts'), read('apps/desktop/src/main/task-runner.ts'), read('packages/core/src/list-rows.ts')]), [])
})

test('a request between bots written anywhere but sendPeer fails, and a list row of kind bot does not', () => {
  const item = "export const ask = (enqueue, paths) => enqueue(paths, { botId: 'b2', kind: 'bot', text: 'look this up' })"
  assert.deepEqual(peerProblems([{ path: 'apps/desktop/src/main/quick-bot.ts', text: item }]), ['apps/desktop/src/main/quick-bot.ts:1: a request between bots is written outside sendPeer'])
  assert.deepEqual(peerProblems([{ path: TOOLS, text: item }]), [`${TOOLS}:1: a request between bots is written outside sendPeer`])
  assert.deepEqual(peerProblems([{ path: TOOLS, text: "export function sendPeer(enqueue, paths) { return enqueue(paths, { botId: 'b2', kind: 'bot', text: 'look this up' }) }" }]), [])
  assert.deepEqual(peerProblems([{ path: 'packages/core/src/list-rows.ts', text: "export const row = room => ({ room, kind: 'bot', name: 'n' })" }]), [])
})

test('a named bot cannot reach a throwaway session: runBot outside runOne, runOne without the botId check, or a dispatch that skips waitPeer fails', () => {
  const team = read(TEAM)
  assert.deepEqual(peerProblems([{ path: TEAM, text: `${team.text}\nexport const again = (deps, prompt) => runBot(deps, prompt, {})` }]).map(one => one.replace(/:\d+:/, ':')), [`${TEAM}: runBot is used outside runOne`])
  assert.deepEqual(peerProblems([{ path: TEAM, text: team.text.replace("m?.state === 'hired' && !m.botId && ", "m?.state === 'hired' && ") }]).map(one => one.replace(/:\d+:/, ':')), [`${TEAM}: runOne starts a member without checking it has no botId`])
  assert.deepEqual(peerProblems([{ path: TEAM, text: team.text.replace('peer(id) ? waitPeer(taskId, leadChannel, id) : ', '') }]).map(one => one.replace(/:\d+:/, ':')), [`${TEAM}: dispatch does not send a named bot's part to waitPeer before supervise`])
  assert.deepEqual(peerProblems([{ path: TEAM, text: `${team.text}\nexport const direct = (taskId, channel, id, kit) => runOne(taskId, channel, id, undefined, kit, 0)` }]).map(one => one.replace(/:\d+:/, ':')), [`${TEAM}: runOne( is called outside supervise`])
})

test('the token budget is compared only where the root total is worked out', () => {
  assert.deepEqual(peerProblems([{ path: 'apps/desktop/src/main/task-runner.ts', text: "import { TASK_TOKEN_BUDGET } from 'core'\nexport const over = task => (task.tokensUsed ?? 0) >= TASK_TOKEN_BUDGET\nexport const left = task => TASK_TOKEN_BUDGET - (task.tokensUsed ?? 0)" }]), ['apps/desktop/src/main/task-runner.ts:2: TASK_TOKEN_BUDGET is compared outside rootLeft', 'apps/desktop/src/main/task-runner.ts:3: TASK_TOKEN_BUDGET is compared outside rootLeft'])
  assert.deepEqual(peerProblems([{ path: TASKS, text: 'export const TASK_TOKEN_BUDGET = 300_000\nexport const rootLeft = (tasks, root) => Math.max(0, TASK_TOKEN_BUDGET - 1)' }]), [])
})

test('test files are not scanned', () => {
  assert.deepEqual(peerProblems([{ path: 'apps/desktop/test/pump-order.test.ts', text: "await enqueue(paths, { botId: 'b', kind: 'bot', text: 't' })" }]), [])
})
