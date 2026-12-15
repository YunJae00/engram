import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { inboxOwnerProblems } from './inbox-owner-scan.mjs'

const RUNNER = 'apps/desktop/src/main/task-runner.ts', TOOLS = 'packages/core/src/company-tools.ts', OTHER = 'apps/desktop/src/main/quick-bot.ts'
const read = path => ({ path, text: readFileSync(join(import.meta.dirname, '..', path), 'utf8') })
const strip = problems => problems.map(one => one.replace(/:\d+:/, ':'))

test('the product code as it is passes', () => {
  assert.deepEqual(inboxOwnerProblems([read(RUNNER), read(TOOLS), read('apps/desktop/src/main/runner.ts'), read('packages/core/src/bot-inbox.ts'), read('apps/desktop/src/main/ipc.ts')]), [])
})

test('an inbox item moved anywhere but the task runner fails, also under another local name, and a method of the same name does not', () => {
  for (const call of ['finish', 'park', 'resumeItem', 'pass', 'requeueClaimed', 'recoverInbox']) {
    assert.deepEqual(strip(inboxOwnerProblems([{ path: OTHER, text: `import { ${call} } from 'core'\nexport const go = paths => ${call}(paths, 'b1', 'i1')` }])), [`${OTHER}: ${call}( moves an inbox item outside ${RUNNER}`])
  }
  assert.deepEqual(strip(inboxOwnerProblems([{ path: OTHER, text: "import { finish as close } from 'core'\nexport const go = paths => close(paths, 'b1', 'i1', 'done')" }])), [`${OTHER}: finish( moves an inbox item outside ${RUNNER}`])
  assert.deepEqual(inboxOwnerProblems([{ path: OTHER, text: "export class Turn { finish() { return 1 } end() { this.finish() } }\nconst finish = () => 2\nexport const again = () => finish()" }]), [])
  assert.deepEqual(inboxOwnerProblems([{ path: RUNNER, text: "import { finish } from 'core'\nexport const go = paths => finish(paths, 'b1', 'i1', 'done')" }]), [])
})

test('each kind of written item has one writer: a request in sendPeer, a reply in peerDone, an owed result in owe', () => {
  const bot = "{ botId: 'b2', kind: 'bot', text: 'count the boxes' }"
  assert.deepEqual(strip(inboxOwnerProblems([{ path: OTHER, text: `import { enqueue } from 'core'\nexport const ask = paths => enqueue(paths, ${bot})` }])), [`${OTHER}: a request between bots is enqueued outside sendPeer`])
  assert.deepEqual(inboxOwnerProblems([{ path: TOOLS, text: `import { enqueue } from './bot-inbox.js'\nexport async function sendPeer(paths) { return enqueue(paths, ${bot}) }` }]), [])
  const reply = "import { enqueue, replyItemId } from 'core'\nexport const home = paths => enqueue(paths, { id: replyItemId('j', 'p'), botId: 'b1', kind: 'bot_reply', text: '' })"
  assert.deepEqual(strip(inboxOwnerProblems([{ path: RUNNER, text: reply }])), [`${RUNNER}: a reply coming home is enqueued outside peerDone`])
  assert.deepEqual(inboxOwnerProblems([{ path: RUNNER, text: reply.replace('export const home', 'export const peerDone') }]), [])
  const owed = "import { enqueue, owedItemId } from 'core'\nexport const restart = async (paths, task) => {\n  const id = owedItemId(task.id)\n  await enqueue(paths, { id, botId: task.botId, kind: 'bot_reply', text: '' })\n}"
  assert.deepEqual(strip(inboxOwnerProblems([{ path: RUNNER, text: owed }])), [`${RUNNER}: a result step owed is enqueued outside owe`])
  assert.deepEqual(strip(inboxOwnerProblems([{ path: RUNNER, text: "import { enqueue } from 'core'\nexport const later = (paths, task) => enqueue(paths, { id: `report:${task.id}`, botId: task.botId, kind: 'bot_reply', text: '' })" }])), [`${RUNNER}: a result step owed is enqueued outside owe`])
  assert.deepEqual(inboxOwnerProblems([{ path: RUNNER, text: owed.replace('export const restart', 'export const owe') }]), [])
})

test('test files and the inbox module itself are not scanned', () => {
  assert.deepEqual(inboxOwnerProblems([{ path: 'apps/desktop/test/pump-order.test.ts', text: "import { finish } from 'core'\nawait finish(paths, 'b', 'i', 'done')" }, read('packages/core/src/bot-inbox.ts')]), [])
})
