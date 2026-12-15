import assert from 'node:assert/strict'
import { test } from 'node:test'
import { busyThrowProblems } from './busy-throw-scan.mjs'

const LEDGER = 'packages/core/src/job-ledger.ts'
const tag = "export const line = (fact) => { const tag = { running: 'still working', asking: 'waiting on the person' }[fact.state]; return tag }"
const words = 'a busy bot queues the message instead'

test('the part state word in the ledger is the one allowed use', () => {
  assert.deepEqual(busyThrowProblems([{ path: LEDGER, text: tag }]), [])
})

test('the same words anywhere else fail, as a string, a template, a regex or a different node of the ledger', () => {
  assert.deepEqual(busyThrowProblems([{ path: 'apps/desktop/src/main/quick-bot.ts', text: "export const refuse = () => { throw new Error('This conversation is still working. Stop it or wait.') }" }]), [`apps/desktop/src/main/quick-bot.ts:1: "still working" in product code; ${words}`])
  assert.deepEqual(busyThrowProblems([{ path: 'apps/desktop/src/main/ipc.ts', text: 'export const busy = (error) => /still working/.test(String(error))\nexport const said = (name) => `${name} is still working on it`' }]), [`apps/desktop/src/main/ipc.ts:1: "still working" in product code; ${words}`, `apps/desktop/src/main/ipc.ts:2: "still working" in product code; ${words}`])
  assert.deepEqual(busyThrowProblems([{ path: LEDGER, text: `${tag}\nexport const other = { running: 'still working' }\nexport const label = 'still working'` }]), [`${LEDGER}:2: "still working" in product code; ${words}`, `${LEDGER}:3: "still working" in product code; ${words}`])
})

test('a throw inside an if that asks whether the channel is taken fails, whatever the message', () => {
  const text = "export function chat(channels, channel) {\n  if (channels.has(channel)) throw new Error('Busy.')\n  if (!channels.has(channel) && channel) { channels.add(channel) } else { return }\n  if (channel && channels.has(channel)) { log(channel); throw new Error('No.') }\n}"
  assert.deepEqual(busyThrowProblems([{ path: 'apps/desktop/src/main/task-runner.ts', text }]), [`apps/desktop/src/main/task-runner.ts:2: a throw on a busy channel; ${words}`, `apps/desktop/src/main/task-runner.ts:4: a throw on a busy channel; ${words}`])
})

test('tests may quote the old words', () => {
  assert.deepEqual(busyThrowProblems([{ path: 'apps/desktop/test/quick-bot.test.ts', text: "expect(error).not.toMatch(/still working/)" }]), [])
})
