import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { orderClause, specOrderProblems } from './spec-order-scan.mjs'

const code = "export const INBOX_PRIORITY: Record<InboxKind, 0 | 1 | 2 | 3> = { scheduled: 3, user: 0, bot: 2, bot_reply: 1 }\nconst TIE_BREAK = ['createdAt', 'id'] as const\n"
const full = '`user`, then `bot_reply`, then `bot`, then `scheduled`; inside a kind by `createdAt`, then `id`'
const specs = (answer, states) => [{ path: 'docs/spec/ANSWER-SPEC.md', text: answer }, { path: 'docs/spec/TASK-TURN-STATES.md', text: states }]

test('the clause is built from the priority table and the tie-break keys, whatever order the table is written in', () => {
  assert.equal(orderClause(code).text, full)
  assert.equal(orderClause(readFileSync(join(import.meta.dirname, '..', 'packages/core/src/bot-inbox.ts'), 'utf8')).text, full)
})

test('specs that state the whole rule pass', () => {
  assert.deepEqual(specOrderProblems(code, specs(`A bot picks its work (${full}).`, `- Order: ${full}.`)), [])
})

test('an order stated without the id tie-break fails, in any wording', () => {
  for (const line of ['`user`, then `bot_reply`, then `bot`, then `scheduled`; inside a kind the oldest first.', 'Order is user > bot_reply > bot > scheduled.', 'Inside one kind, the oldest first.', 'One function decides what a bot runs next.', '`user`, then `bot_reply`, then `bot`, then `scheduled`; inside a kind by `createdAt`.'])
    assert.deepEqual(specOrderProblems(code, specs(line, `- Order: ${full}.`)), [`docs/spec/ANSWER-SPEC.md:1: the inbox order is stated without the full rule "${full}"`])
})

test('a spec that never states the order, or is missing, fails', () => {
  assert.deepEqual(specOrderProblems(code, specs(`(${full})`, 'Items wait in an inbox.')), [`docs/spec/TASK-TURN-STATES.md: the inbox order "${full}" is not stated`])
  assert.deepEqual(specOrderProblems(code, specs(`(${full})`, `(${full})`).slice(0, 1)), ['docs/spec/TASK-TURN-STATES.md: the spec file is missing'])
})

test('a changed tie-break in code makes the old spec wording fail', () => {
  assert.equal(specOrderProblems(code.replace("'createdAt', 'id'", "'id'"), specs(`(${full})`, `(${full})`)).length, 2)
})

test('another rule file that states the order is held to the same rule', () => {
  assert.deepEqual(specOrderProblems(code, [...specs(`(${full})`, `(${full})`), { path: 'CLAUDE.md', text: 'ok\nQueue: `user` > `bot`' }]), [`CLAUDE.md:2: the inbox order is stated without the full rule "${full}"`])
})
