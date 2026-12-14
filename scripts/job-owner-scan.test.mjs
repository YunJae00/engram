import { strict as assert } from 'node:assert'
import { writeFileSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'

const file = join(import.meta.dirname, '..', 'apps/desktop/src/main/job-owner-mutation.ts')
const task = body => `export function mutation(task: DelegatedTask): void { ${body} }`
const typed = (type, body) => `export function mutation(task: ${type}): void { ${body} }`
const draft = body => `type Draft = Omit<DelegatedTask, 'state' | 'close'> & { state: DelegatedTask['state']; close?: DelegatedTask['close'] }\nexport function mutation(edit: (change: (t: Draft) => void) => void, ready: boolean): void { edit(t => { ${body} }) }`
const update = body => `export const mutation = (paths: VaultPaths) => updateTask(paths, 'id', t => { ${body} })`
const cases = {
  element: task("task['state'] = 'done'"),
  destructure: task("({ state: task.state } = { state: 'done' })"),
  arrayDestructure: task("[task.state] = ['done']"),
  assign: task("Object.assign(task, { state: 'done' })"),
  defineProperty: task("Object.defineProperty(task, 'state', { value: 'done' })"),
  defineProperties: task("Object.defineProperties(task, { state: { value: 'done' } })"),
  spread: task("const copy = { ...task, state: 'done' }; Object.assign(task, copy)"),
  compound: task("task['state'] ||= 'done'"),
  close: task("task['close'] = { key: 'x', covers: [], phase: 'ready', calls: 0 }"),
  closeRecord: task("const close = task.close!; close['phase'] = 'ready'"),
  closeDestructured: task("const { close } = task; if (close) close.calls++"),
  closeDelete: task("delete task.close"),
  reflect: task("Reflect.set(task, 'state', 'done')"),
  alias: task("const same = task; same.state = 'done'"),
  draftInEdit: draft("if (ready) t.state = 'queued'"),
  draftClose: draft("t.close = undefined"),
  omit: typed("Omit<DelegatedTask, 'close'>", "task.state = 'done'"),
  pick: typed("Pick<DelegatedTask, 'state'>", "task.state = 'done'"),
  partial: typed("Partial<DelegatedTask>", "task.state = 'done'"),
  readonly: typed("Readonly<DelegatedTask>", "Object.assign(task, { state: 'done' })"),
  required: typed("Required<DelegatedTask>", "task.close.phase = 'ready'"),
  intersection: typed("DelegatedTask & { extra: true }", "task.state = 'done'"),
  updateClose: update("t.close = { key: 'x', covers: [], phase: 'ready', calls: 0 }"),
  updateClosePhase: update("if (t.close) t.close.phase = 'delivered'"),
  updateAssign: update("Object.assign(t, { state: 'done' })"),
}
const owner = {
  draftState: update("t.state = 'queued'"),
  transition: task("Object.assign(task, transitionJob(task, { type: 'stop' }))"),
  member: "export function mutation(task: DelegatedTask): void { for (const m of task.team?.members ?? []) m.state = 'released' }",
}
const scan = body => {
  writeFileSync(file, `import { transitionJob, updateTask, type DelegatedTask, type VaultPaths } from 'core'\nexport const used = [transitionJob, updateTask] as const\nexport type Used = VaultPaths\n${body}\n`)
  return spawnSync(process.execPath, ['scripts/job-owner-scan.mjs'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' })
}

test('rejects every guarded task writer form', () => {
  try {
    for (const [name, body] of Object.entries(cases)) {
      const result = scan(body)
      assert.equal(result.status, 1, `${name}: ${result.stderr}`)
      assert.match(result.stderr, /job-owner-mutation\.ts:[45]\n/, name)
    }
  } finally { unlinkSync(file) }
})

test('accepts a write that goes through the owner, and a teammate state', () => {
  try {
    for (const [name, body] of Object.entries(owner)) assert.equal(scan(body).status, 0, name)
  } finally { unlinkSync(file) }
})
