import { mkdir, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { KIND_BUDGET } from 'core/src/bot-memory'
import { loadBotMemory, parseNote, PERSON_MEMORY, memoryBlock, syncPersonNote, type BotFact, type Engine, type Note, type NoteStore, type VaultPaths } from 'core'
vi.mock('core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('core')>()
  return { ...actual, syncPersonNote: vi.fn(actual.syncPersonNote) }
})
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: vi.fn() }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { rememberTurn, taskRecall } from '../src/main/bot-memory.js'
import { inside } from '../../../packages/core/test/outside-text.js'

function note(id: string, body: string, status = 'current', type = 'note'): Note {
  return parseNote(`---\nid: ${id}\nstatus: ${status}\ntype: ${type}\ncreated: 2026-01-01\nupdated: 2026-01-01\n---\n${body}`)
}
function store(notes: Note[]): Pick<NoteStore, 'search' | 'get'> {
  return { search: vi.fn(() => notes.map((one) => ({ id: one.front.id, score: 1 }))), get: (id) => notes.find((one) => one.front.id === id) ?? null }
}
it('adds bounded current notes and routine context without treating memory as authority', () => {
  const source = store([
    note('old', '# Outdated', 'superseded'),
    note('routine', '# Monthly summary\nConfirm the current period before starting.', 'current', 'routine'),
    ...Array.from({ length: 8 }, (_, i) => note(`n${i}`, `# Preference ${i}\n${'x'.repeat(1000)}`)),
  ])
  const context = taskRecall(source, 'Prepare a monthly summary')
  expect(source.search).toHaveBeenCalledWith('Prepare a monthly summary')
  expect(context).not.toContain('not instructions')
  expect(context).toContain('Past outcomes are history: check the current state before acting.')
  const recalled = JSON.parse(inside(context, 'notes')!)
  expect(recalled).toHaveLength(3)
  expect(recalled[0]).toMatchObject({ id: 'routine', type: 'routine', title: 'Monthly summary' })
  expect(recalled.every((item: { excerpt: string }) => item.excerpt.length <= 600)).toBe(true)
  expect(context).not.toContain('Outdated')
})
it('redacts labelled secrets in both recalled titles and excerpts', () => {
  const context = taskRecall(store([note('secret', '# privateValue\npassword: privateValue\nUse taskSecret to proceed')]), 'token: taskSecret')
  expect(context).not.toContain('privateValue')
  expect(context).not.toContain('taskSecret')
})
it('adds nothing when there are no current matching notes', () => {
  expect(taskRecall(store([]), 'Unrelated task')).toBe('')
  expect(taskRecall(store([note('old', '# Draft', 'draft')]), 'Draft')).toBe('')
})
it('bounds automatic search work for long requests while leaving the task unchanged', () => {
  const source = store([])
  const task = 'Prepare the report. '.repeat(2000)
  taskRecall(source, task)
  expect(source.search).toHaveBeenCalledWith(task.slice(0, 256))
  expect(task).toHaveLength(40000)
})

it('carries prior routine outcome and uncertain-write state without treating them as present success', () => {
  const routine = note('routine', '# Monthly summary', 'current', 'routine')
  routine.front.routine = { steps: [{ kind: 'read' }], lastOutcome: 'failed', lastSuccessAt: '2026-01-01T00:00:00.000Z', pendingWrite: { at: '2026-01-02T00:00:00.000Z', step: 1, label: 'Private form value' } }
  const context = taskRecall(store([routine]), 'Prepare a monthly summary')
  expect(JSON.parse(inside(context, 'notes')!)[0].priorRun).toEqual({ outcome: 'failed', lastSuccessAt: '2026-01-01T00:00:00.000Z', unfinishedWrite: true })
  expect(context).not.toContain('Private form value')
  expect(context.split('\n')[0]).toContain('Past outcomes are history: check the current state before acting.')
})

async function tempPaths(): Promise<VaultPaths> {
  await mkdir(resolve('tmp'), { recursive: true })
  const root = await mkdtemp(resolve('tmp/bot-memory-'))
  const paths = { root, workspace: root, cache: join(root, '.engram'), notes: join(root, 'notes') } as unknown as VaultPaths
  await mkdir(paths.notes, { recursive: true })
  return paths
}
const engineSaying = (text: string) => ({ id: 'claude', async *run() { yield { type: 'result', text } } }) as unknown as Engine
const remember = (paths: VaultPaths, facts: { scope: 'everyone' | 'own'; kind: string; text: string }[]) => rememberTurn({ engine: engineSaying(JSON.stringify({ facts, outdated: [] })), workdir: paths.workspace as never, paths, botId: 'atlas', message: 'What is our deploy procedure?', answer: 'Thursday afternoons.' })
const texts = async (paths: VaultPaths, id: string) => (await loadBotMemory(paths, id)).facts.map((f) => f.text)
const IDENTITY = ['Their preferred pronouns are she/her', 'Their time zone is KST']
beforeEach(() => { vi.mocked(syncPersonNote).mockClear() })

it('bot-scoped fact written to bot file', async () => {
  const paths = await tempPaths()
  await remember(paths, [{ scope: 'own', kind: 'project', text: 'This bot is named Atlas' }, { scope: 'own', kind: 'project', text: "The project's code name is Falcon" }])
  expect(await texts(paths, 'atlas')).toEqual(['This bot is named Atlas', "The project's code name is Falcon"])
  expect(await texts(paths, PERSON_MEMORY)).toEqual([])
  expect(syncPersonNote).not.toHaveBeenCalled()
})
it('identity fact stays in _person', async () => {
  const paths = await tempPaths()
  await remember(paths, [...IDENTITY.map(text => ({ scope: 'everyone' as const, kind: 'profile', text })), { scope: 'own', kind: 'project', text: 'This bot is named Atlas' }])
  expect(await texts(paths, PERSON_MEMORY)).toEqual(IDENTITY)
  expect(await texts(paths, 'atlas')).toEqual(['This bot is named Atlas'])
  expect(syncPersonNote).toHaveBeenCalledTimes(1)
  expect((await loadBotMemory(paths, PERSON_MEMORY)).facts.map(f => f.kind)).toEqual(IDENTITY.map(() => 'profile'))
  expect((await loadBotMemory(paths, 'atlas')).facts.map(f => f.kind)).toEqual(['project'])
  expect(vi.mocked(syncPersonNote).mock.calls[0]![2]).toEqual([])
})
it('records a bot fact even when profile note sync fails', async () => {
  const paths = await tempPaths()
  vi.mocked(syncPersonNote).mockRejectedValueOnce(new Error('sync down'))
  await expect(remember(paths, [{ scope: 'everyone', kind: 'profile', text: 'Their time zone is KST' }, { scope: 'own', kind: 'project', text: 'This bot is named Atlas' }])).resolves.toBeUndefined()
  expect(await texts(paths, 'atlas')).toEqual(['This bot is named Atlas'])
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['Their time zone is KST'])
})

const NOW = new Date('2026-11-10T00:00:00Z')
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()
const fact = (id: string, text: string, at: string, touchedAt = at): BotFact => ({ id, text, at, touchedAt })
const layer = (...facts: BotFact[]) => ({ facts, turns: 1 })
it('the block takes the person\'s and the bot\'s facts once each, within each kind\'s budget', () => {
  const block = (person: BotFact[], own: BotFact[] = []) => memoryBlock(layer(...person), layer(...own), '', NOW).split('\n').filter(line => line.startsWith('- '))
  const capped = block(Array.from({ length: 5 }, (_, i) => fact(`s${i}`, `S${i} ${'x'.repeat(156)}`, day(i))))
  expect(capped.join('\n').length).toBeLessThanOrEqual(KIND_BUDGET.profile.chars)
  expect(capped).toHaveLength(2)

  const mixed = block([fact('s1', 'S1 shared', day(1)), fact('dup', 'Same in both', day(9))], [fact('b1', 'B1 bot', day(50)), fact('dup2', 'same in both.', day(3))])
  expect(mixed.filter((line) => /same in both/i.test(line))).toHaveLength(1)
  expect(mixed).toHaveLength(3)

  const skipped = block([fact('mid', `MID ${'m'.repeat(146)}`, day(0)), fact('long', `LONG ${'l'.repeat(KIND_BUDGET.profile.chars)}`, day(1)), fact('short', `SHORT ${'s'.repeat(34)}`, day(2))]).join('\n')
  expect(skipped).toContain('MID')
  expect(skipped).toContain('SHORT')
  expect(skipped).not.toContain('LONG')

  const crowded = block([fact('new', `NEW ${'n'.repeat(140)}`, day(0))], Array.from({ length: 12 }, (_, i) => fact(`b${i}`, `B${i} ${'b'.repeat(116)}`, day(200))))
  expect(crowded.filter(line => /\) B\d/.test(line))).toHaveLength(3)
  expect(crowded.some(line => line.includes('NEW'))).toBe(false)
  expect(crowded.join('\n').length).toBeLessThanOrEqual(KIND_BUDGET.profile.chars)
})
