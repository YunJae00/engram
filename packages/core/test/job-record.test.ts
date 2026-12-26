import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createTask, listTasks, updateTask, type DelegatedTask } from '../src/delegated-tasks.js'
import { addUnread, dropUnread, noteAction, noteDone, notePlan, noteTurn, resumeText, type JobRecord } from '../src/job-record.js'
import { taskPlan } from '../src/agent-plan.js'
import { resumeLines } from '../src/prompt.js'
import type { AgentLoopResult, AgentLoopStep } from '../src/agent-loop.js'
import type { VaultPaths } from '../src/vault.js'
import { inside } from './outside-text.js'
import { copyRefused } from './helpers.js'

vi.mock('node:fs/promises', async real => { const fs = await real<typeof import('node:fs/promises')>(); return { ...fs, copyFile: vi.fn(fs.copyFile) } })

async function tempPaths(): Promise<VaultPaths> {
  const root = await mkdtemp(join(tmpdir(), 'engram-record-'))
  return { root, workspace: root, cache: join(root, '.engram') } as unknown as VaultPaths
}
const recorded = (request: string, result: AgentLoopResult): string => { const job: { record?: JobRecord } = {}; for (const step of result.steps.filter(one => one.committed)) noteAction(job, step.tool, step.args); noteTurn(job, request, result); return resumeText(job.record, [], []) }
const done = { answer: 'Done', steps: [], fellBack: false }
const stored = (paths: VaultPaths) => join(paths.cache, 'tasks.json')
const copy = (paths: VaultPaths) => join(paths.cache, 'tasks.pre-step4.json')
const oldFile = (tasks: unknown[]) => JSON.stringify({ tasks }, null, 4) + '\n'
const oldTask = (id: string, extra: object = {}) => ({ id, goal: `Count the oak trees on lot ${id}`, botId: 'grove', state: 'waiting', turns: 1, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', approvals: [], log: [], ...extra })

it('copies the tasks file byte for byte before the first write, and never again', async () => {
  const paths = await tempPaths()
  await mkdir(paths.cache, { recursive: true })
  const before = oldFile([oldTask('a')])
  await writeFile(stored(paths), before)
  await updateTask(paths, 'a', t => { t.turns = 2 })
  expect(await readFile(copy(paths), 'utf8')).toBe(before)
  await updateTask(paths, 'a', t => { t.turns = 3 })
  await writeFile(stored(paths), oldFile([oldTask('a', { turns: 9 })]))
  await updateTask(paths, 'a', t => { t.turns = 10 })
  expect(await readFile(copy(paths), 'utf8')).toBe(before)
})

it('makes no copy when there is no tasks file, and the write still works', async () => {
  const paths = await tempPaths()
  await createTask(paths, 'Water the greenhouse ferns', 'grove')
  await expect(readFile(copy(paths))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await listTasks(paths)).toHaveLength(1)
})

it('fails the write and leaves the tasks file as it was when the copy cannot be made', async () => {
  const paths = await tempPaths()
  await mkdir(paths.cache, { recursive: true })
  const before = oldFile([oldTask('a')])
  await writeFile(stored(paths), before)
  vi.mocked(copyFile).mockRejectedValueOnce(copyRefused())
  await expect(updateTask(paths, 'a', t => { t.turns = 2 })).rejects.toThrow()
  expect(await readFile(stored(paths), 'utf8')).toBe(before)
})

it('copies a tasks file that is not JSON too, and still refuses to overwrite it', async () => {
  const paths = await tempPaths()
  await mkdir(paths.cache, { recursive: true })
  await writeFile(stored(paths), '{"tasks": [ broken')
  await expect(createTask(paths, 'Prune the apple rows', 'grove')).rejects.toThrow()
  expect(await readFile(stored(paths), 'utf8')).toBe('{"tasks": [ broken')
  expect(await readFile(copy(paths), 'utf8')).toBe('{"tasks": [ broken')
})

it('lists the good records of a file with one broken record and keeps the broken one through every write', async () => {
  const paths = await tempPaths()
  await mkdir(paths.cache, { recursive: true })
  const broken = { id: 'b', goal: 7, botId: 'grove', state: 'running' }
  const current = oldTask('c', { record: { done: [{ at: '2026-10-01T00:00:00.000Z', kind: 'answer', text: 'Forty oaks.' }], next: 'Count lot d' }, scheduled: true, futureField: { kept: 1 } })
  await writeFile(stored(paths), oldFile([oldTask('a'), broken, current]))
  expect((await listTasks(paths)).map(t => t.id)).toEqual(['a', 'c'])
  await updateTask(paths, 'a', t => { t.turns = 4 })
  const raw = JSON.parse(await readFile(stored(paths), 'utf8'))
  expect(raw.unreadable).toEqual([broken])
  expect(raw.tasks.find((t: DelegatedTask) => t.id === 'c')).toMatchObject({ futureField: { kept: 1 }, scheduled: true, record: { next: 'Count lot d' } })
  await createTask(paths, 'Fence the south lot', 'grove')
  expect(JSON.parse(await readFile(stored(paths), 'utf8')).unreadable).toEqual([broken])
})

it('reads a job whose record or schedule flag is odd, dropping only that field', async () => {
  const paths = await tempPaths()
  await mkdir(paths.cache, { recursive: true })
  await writeFile(stored(paths), oldFile([oldTask('n', { record: 12 }), oldTask('s', { record: 'x'.repeat(5_000_000) }), oldTask('m', { record: { next: 'Count lot m' } }), oldTask('f', { scheduled: 'yes' })]))
  const tasks = await listTasks(paths)
  expect(tasks.map(t => t.id)).toEqual(['n', 's', 'm', 'f'])
  expect(tasks.find(t => t.id === 'n')!.record).toBeUndefined()
  expect(tasks.find(t => t.id === 's')!.record).toBeUndefined()
  expect(tasks.find(t => t.id === 'm')!.record).toEqual({ done: [], next: 'Count lot m' })
  expect(tasks.find(t => t.id === 'f')!.scheduled).toBeUndefined()
})

it('keeps the newest 40 progress lines, each once, and no labelled secret', async () => {
  const job: { record?: JobRecord } = {}
  for (let i = 0; i < 41; i++) noteDone(job, 'part', `Mina: done, ${i} items`)
  expect(job.record!.done).toHaveLength(40)
  expect(job.record!.done[0]!.text).toBe('Mina: done, 1 items')
  noteDone(job, 'answer', 'Logged in with password: plum-87 and found nine.')
  noteAction(job, 'press', { target: 'Submit order' })
  expect(job.record!.done.filter(line => line.kind === 'action')).toHaveLength(1)
  expect(JSON.stringify(job)).not.toContain('plum-87')
})

it('writes a finished plan phase once with its finding', () => {
  const job: { record?: JobRecord } = {}
  notePlan(job, { phases: ['Open the ledger', 'Total the column'], completed: 0 })
  notePlan(job, { phases: ['Open the ledger', 'Total the column'], completed: 1 }, 'Ledger open at March')
  notePlan(job, { phases: ['Open the ledger', 'Sum by hand'], completed: 1 })
  expect(job.record!.plan).toEqual({ phases: ['Open the ledger', 'Sum by hand'], completed: 1 })
  expect(job.record!.done.map(line => line.text)).toEqual(['Ledger open at March'])
})

it('a plan rebuilt from the record continues at the same phase', async () => {
  const steps: AgentLoopStep[] = []
  const saved: { phases: string[]; completed: number }[] = []
  const plan = taskPlan(steps, undefined, one => saved.push(one))
  await plan.tool.run({ phases: ['Find the tide table', 'Read Sunday low tide', 'Write the note'] }, { task: '' })
  steps.push({ tool: 'open_page', args: {}, observation: 'Tide table for the bay' })
  await plan.tool.run({ evidenceStep: 1, finding: 'Table found' }, { task: '' })
  steps.push({ tool: 'open_page', args: {}, observation: 'Sunday low tide 05:12' })
  await plan.tool.run({ remainingPhases: ['Check Monday too', 'Write the note'], evidenceStep: 2, finding: 'Sunday read' }, { task: '' })
  expect(saved.at(-1)).toEqual({ phases: ['Find the tide table', 'Check Monday too', 'Write the note'], completed: 1 })
  const later: AgentLoopStep[] = []
  const again = taskPlan(later, saved.at(-1))
  expect(again.completed()).toBe(1)
  expect(again.pending()).toBe('Unverified phase 2/3: Check Monday too')
  later.push({ tool: 'open_page', args: {}, observation: 'Monday low tide 05:58' })
  await again.tool.run({ evidenceStep: 1, finding: 'Monday read' }, { task: '' })
  expect(again.completed()).toBe(2)
})

it('keeps a message unread until a model step reads it', () => {
  const job: { record?: JobRecord } = {}
  addUnread(job, 'Only the north shore')
  addUnread(job, 'And before noon')
  expect(resumeText(job.record, job.record!.unread!, [])).toContain('User messages saved for this model call: ["Only the north shore","And before noon"]')
  dropUnread(job, ['Only the north shore'])
  expect(job.record!.unread).toEqual(['And before noon'])
  dropUnread(job, ['And before noon'])
  expect(job.record!.unread).toBeUndefined()
})

it('drops what only a live job needs from a finished job once a newer job of the bot has a record', async () => {
  const paths = await tempPaths()
  const first = await createTask(paths, 'Map the hiking huts', 'grove')
  await updateTask(paths, first.id, t => { noteTurn(t, t.goal, { answer: 'Six huts.', fellBack: false, steps: [{ tool: 'collect_results', args: {}, observation: '{"huts":6}' }] }); addUnread(t, 'Add the lake hut'); t.close = { key: `${first.id}:lead`, covers: [], phase: 'delivered', draft: 'Six huts.', calls: 1 }; t.state = 'done' })
  expect((await listTasks(paths))[0]!.record).toMatchObject({ collection: '{"huts":6}', unread: ['Add the lake hut'] })
  const second = await createTask(paths, 'Price the hut beds', 'grove')
  await updateTask(paths, second.id, t => { noteTurn(t, t.goal, done) })
  const finished = (await listTasks(paths)).find(t => t.id === first.id)!.record!
  expect(finished.recent).toBeUndefined()
  expect(finished.collection).toBeUndefined()
  expect(finished.unread).toBeUndefined()
  expect(finished.last).toBe('Six huts.')
})

it('retains bounded history for incomplete work and questions but not completed tasks, and a finished job is recorded as ended so the same words asked again are new work', () => {
  expect(recorded('first job', done)).toContain('that job ended. A later request is new work, even in the same words.')
  expect(recorded('first job', done)).not.toContain('Do not repeat')
  const held = recorded('first job', { ...done, incomplete: 'Verify total', answer: 'Result may be incomplete', steps: [{ tool: 'read', args: {}, observation: 'x'.repeat(30000) }] })
  expect(held.length).toBeLessThan(10000)
  expect(JSON.parse(held)).toMatchObject({ request: 'first job', remaining: 'Verify total' })
  expect(recorded('first job', { ...done, asked: true })).toContain('Waiting for')
  const prompt = resumeLines(held).join('\n')
  expect(prompt).toContain('Use it only if this request continues that job')
  expect(inside(prompt, 'checkpoint')).toBe(held.trim())
  expect(prompt).toContain('look at the current state before acting')
  expect(recorded('password: qwerty123', { ...done, incomplete: 'type qwerty123' })).not.toContain('qwerty123')
})

it('retains collected values even after more than eight later observations', () => {
  const collection = JSON.stringify({ results: { first: { remark: 'Verified first detail' } }, missing: ['last'] })
  const steps = [{ tool: 'collect_results', args: {}, observation: collection }, ...Array.from({ length: 12 }, () => ({ tool: 'read_open_page', args: {}, observation: 'Other page' }))]
  const checkpoint = JSON.parse(recorded('Continue reading entries', { answer: 'Still reading', steps, fellBack: false }))
  expect(checkpoint.collection).toBe(collection)
  expect(checkpoint.recentResults).toHaveLength(8)
})

it('stays valid JSON when a labelled secret ends in a character JSON escapes', () => {
  const checkpoint = recorded('use the token ab12\\ for the deploy', { answer: 'token ab12\\ worked', steps: [{ tool: 'read', args: { q: 'token ab12\\' }, observation: 'saw ab12\\ "quoted"' }], fellBack: false, incomplete: 'Retry ab12\\' })
  expect(checkpoint).not.toContain('ab12')
  expect(JSON.parse(checkpoint)).toMatchObject({ request: 'use the token •••••• for the deploy', remaining: 'Retry ••••••', lastResponse: 'token •••••• worked' })
})

it('keeps its own field names when a labelled secret equals one of them', () => {
  const checkpoint = JSON.parse(recorded('my token: actions', { answer: 'ok', steps: [{ tool: 'press', args: { target: 'Send' }, observation: 'sent', committed: true }], fellBack: false, incomplete: 'check' }))
  expect(checkpoint.committedActions).toEqual([{ tool: 'press', args: { target: 'Send' } }])
  expect(checkpoint.request).toBe('my token: ••••••')
  const job: { record?: JobRecord } = {}
  addUnread(job, 'my token: unread')
  expect(job.record!.unread).toEqual(['my token: ••••••'])
})

it('cleans a labelled secret used as a key inside committed action arguments', () => {
  const checkpoint = recorded('my token: request', { answer: 'ok', steps: [{ tool: 'press', args: { request: 'safe' }, observation: 'sent', committed: true }], fellBack: false, incomplete: 'check' })
  expect(checkpoint).not.toMatch(/"request":"safe"/)
  expect(JSON.parse(checkpoint).committedActions).toEqual([{ tool: 'press', args: { '••••••': 'safe' } }])
})

it('cleans the job record of a value a later unread message labels as a secret', () => {
  const job: { record?: JobRecord } = {}
  noteTurn(job, 'deploy', { ...done, answer: 'Tried ab12\\ once', incomplete: 'retry' })
  addUnread(job, 'the token ab12\\ is wrong')
  expect(JSON.stringify(job)).not.toContain('ab12')
  expect(job.record!.unread).toEqual(['the token •••••• is wrong'])
})
