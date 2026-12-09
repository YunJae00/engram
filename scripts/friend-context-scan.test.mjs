import assert from 'node:assert/strict'
import { test } from 'node:test'
import { friendContextProblems } from './friend-context-scan.mjs'

const producer = text => ({ path: 'packages/core/src/shared-info.ts', text })
const step = (body, imports = "import { runBot, sharedFor } from 'core'") => ({ path: 'apps/desktop/src/main/orchard.ts', text: `${imports}\nexport async function reply(paths, friend) {\n${body}\n}` })
const clean = step('  const shared = await sharedFor(paths, friend, [], new Date())\n  return runBot(deps, question, { role: \'answer\', context: { team: shared.open } })')

test('one answer step built by sharedFor, with a producer importing only its list, passes', () => {
  assert.deepEqual(friendContextProblems([producer("import { join } from 'node:path'\nimport { readRecordFile } from './record-file.js'"), clean]), [])
})

test('a producer reaching for another store fails', () => {
  assert.deepEqual(friendContextProblems([producer("import { recallFacts } from './bot-memory.js'"), clean]), ['packages/core/src/shared-info.ts:1: the shared-info producer imports ./bot-memory.js, which is not on its list'])
})

test('an answer step file importing a personal reader, or building its context without sharedFor, fails', () => {
  const reads = step('  const shared = await sharedFor(paths, friend, [], new Date())\n  return runBot(deps, question, { role: \'answer\' })', "import { runBot, sharedFor, readBotTranscript as history, PERSON_MEMORY } from 'core'")
  assert.deepEqual(friendContextProblems([reads]), ['apps/desktop/src/main/orchard.ts:1: the file that runs the answer step imports readBotTranscript, which reads personal data', 'apps/desktop/src/main/orchard.ts:1: the file that runs the answer step imports PERSON_MEMORY, which reads personal data'])
  assert.deepEqual(friendContextProblems([step("  return runBot(deps, question, { role: 'answer', context: { team: notes } })")]), ['apps/desktop/src/main/orchard.ts:3: the answer step\'s context is not built by sharedFor'])
})

test('a second answer step anywhere in product code fails, and one in a test does not count', () => {
  const again = { ...clean, path: 'packages/core/src/pear.ts' }
  assert.deepEqual(friendContextProblems([clean, again]), ['the answer step must run in exactly one place, found 2: apps/desktop/src/main/orchard.ts:4, packages/core/src/pear.ts:4'])
  assert.deepEqual(friendContextProblems([clean, { ...clean, path: 'apps/desktop/test/orchard.test.ts' }]), [])
})
