import { strict as assert } from 'node:assert'
import { writeFileSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'

const file = join(import.meta.dirname, '..', 'apps/desktop/src/main/job-owner-mutation.ts')
const cases = {
  element: "task['state'] = 'done'",
  destructure: "({ state: task.state } = { state: 'done' })",
  assign: "Object.assign(task, { state: 'done' })",
  defineProperty: "Object.defineProperty(task, 'state', { value: 'done' })",
  spread: "const copy = { ...task, state: 'done' }; Object.assign(task, copy)",
  compound: "task['state'] ||= 'done'",
  close: "task['close'] = { key: 'x', covers: [], phase: 'ready', calls: 0 }",
  closeRecord: "const close = task.close!; close['phase'] = 'ready'",
  reflect: "Reflect.set(task, 'state', 'done')",
}

test('rejects every guarded task writer form', () => {
  try {
    for (const [name, body] of Object.entries(cases)) {
      writeFileSync(file, `import type { DelegatedTask } from 'core'\nexport function mutation(task: DelegatedTask): void { ${body} }\n`)
      const result = spawnSync(process.execPath, ['scripts/job-owner-scan.mjs'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' })
      assert.equal(result.status, 1, `${name}: ${result.stderr}`)
      assert.match(result.stderr, /job-owner-mutation\.ts:2/, name)
    }
  } finally { unlinkSync(file) }
})
