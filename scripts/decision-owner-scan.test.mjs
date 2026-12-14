import { strict as assert } from 'node:assert'
import { writeFileSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'

const file = join(import.meta.dirname, '..', 'apps/desktop/src/renderer/src/components/decision-owner-mutation.ts')
const head = "import type { DelegatedTaskDto } from '../../../shared/types.js'\nimport type { BotMessage } from '../lib/botThreads.js'\nimport type { AppState } from '../state-types.js'\nexport type Used = [DelegatedTaskDto, BotMessage, AppState]\n"
const cases = {
  question: 'export const waits = (task: DelegatedTaskDto): boolean => !!task.question',
  approvals: 'export const waits = (task: DelegatedTaskDto): boolean => task.approvals.some(one => !one.answer)',
  element: "export const waits = (task: DelegatedTaskDto): boolean => !!task['question']",
  destructure: 'export const waits = (task: DelegatedTaskDto): boolean => { const { question } = task; return !!question }',
  parameter: 'export const waits = ({ approvals }: DelegatedTaskDto): boolean => approvals.length > 0',
  parts: 'export const waits = (task: DelegatedTaskDto): boolean => task.awaitingEmployees === true',
  options: 'export const open = (messages: readonly BotMessage[]): string[] => messages.at(-1)?.options ?? []',
  optionsElement: "export const open = (message: BotMessage): boolean => !!message['options']?.length",
  pressGate: "export const waits = (state: Pick<AppState, 'pressAsks' | 'routineSubmit'>): boolean => state.pressAsks.length > 0",
  submitGate: "export const waits = ({ routineSubmit }: Pick<AppState, 'pressAsks' | 'routineSubmit'>): boolean => !!routineSubmit",
}

test('rejects every form of deriving a waiting or decision state outside roomDecision', () => {
  try {
    for (const [name, body] of Object.entries(cases)) {
      writeFileSync(file, `${head}${body}\n`)
      const result = spawnSync(process.execPath, ['scripts/decision-owner-scan.mjs'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' })
      assert.equal(result.status, 1, `${name}: ${result.stderr}`)
      assert.match(result.stderr, /decision-owner-mutation\.ts:5/, name)
    }
  } finally { unlinkSync(file) }
  const clean = spawnSync(process.execPath, ['scripts/decision-owner-scan.mjs'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' })
  assert.equal(clean.status, 0, clean.stderr)
})
