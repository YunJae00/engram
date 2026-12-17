import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as Core from 'core'

const writes = vi.hoisted(() => ({ count: 0 }))
vi.mock('core', async importOriginal => {
  const real = await importOriginal<typeof Core>()
  return { ...real, changeTasks: (...args: Parameters<typeof real.changeTasks>) => { writes.count++; return real.changeTasks(...args) } }
})
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { addUnread, changeTasks, createTask, enqueue, finish, listTasks, openItems, updateTask, type VaultPaths } from 'core'
import { checkpointsMoved, readResume, turnRecord } from '../src/main/record-store.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

let paths: VaultPaths
beforeEach(async () => { paths = { cache: await mkdtemp(join(tmpdir(), 'engram-record-store-')) } as VaultPaths; writes.count = 0 })
afterEach(() => rm(paths.cache, { recursive: true, force: true }))
const running = async (bot: string, goal = 'Find a quiet campsite by the lake') => { const task = await createTask(paths, goal, bot); await updateTask(paths, task.id, t => { t.state = 'running' }); return task }
const recordOf = async (id: string) => (await listTasks(paths)).find(t => t.id === id)!.record

it('coalesces fifty tool results in 100 ms into at most two writes', async () => {
  const task = await running('camp')
  const record = turnRecord(paths, 'camp', 'Find a quiet campsite by the lake')
  await record.start()
  writes.count = 0
  for (let i = 0; i < 50; i++) { record.observe('open_page', `Campsite ${i}: 12 pitches`); await new Promise(done => setTimeout(done, 2)) }
  await vi.waitFor(async () => expect((await recordOf(task.id))!.recent?.at(-1)?.observation).toBe('Campsite 49: 12 pitches'))
  expect(writes.count).toBeLessThanOrEqual(2)
  expect((await recordOf(task.id))!.recent).toHaveLength(8)
})

it('puts a committed action on disk before the step returns', async () => {
  const task = await running('camp')
  const record = turnRecord(paths, 'camp', 'Book the lakeside pitch')
  await record.start()
  await record.observe('press', 'Booking sent', { target: 'Reserve pitch 4' })
  expect((await recordOf(task.id))!.actions).toEqual([{ tool: 'press', args: { target: 'Reserve pitch 4' } }])
  await record.end({ answer: 'Pitch 4 is booked.', fellBack: false, steps: [{ tool: 'press', args: { target: 'Reserve pitch 4' }, observation: 'Booking sent', committed: true }, { tool: 'press', args: { target: 'Pay deposit' }, observation: 'Paid', committed: true }] }, [])
  expect((await recordOf(task.id))!.actions).toEqual([{ tool: 'press', args: { target: 'Reserve pitch 4' } }, { tool: 'press', args: { target: 'Pay deposit' } }])
})

it('keeps a mid-work message unread in the inbox until the step that read it closes it, and a stop empties it', async () => {
  const hasUnread = async (paths: VaultPaths, botId: string) => (await openItems(paths, botId)).some(item => item.kind === 'user' && item.state === 'queued')
  await running('camp')
  const said = async (text: string) => { const added = await enqueue(paths, { botId: 'camp', kind: 'user', text }); if (!added.ok) throw new Error(added.reason); return added.item.id }
  expect(await hasUnread(paths, 'camp')).toBe(false)
  const first = await said('Only sites with showers')
  expect(await hasUnread(paths, 'camp')).toBe(true)
  const second = await said('Under 30,000 won')
  await finish(paths, 'camp', first, 'done')
  expect(await hasUnread(paths, 'camp')).toBe(true)
  await finish(paths, 'camp', second, 'dropped')
  expect(await hasUnread(paths, 'camp')).toBe(false)
  expect((await readResume(paths, 'camp', [])).unread).toEqual([])
  await enqueue(paths, { botId: 'camp', kind: 'scheduled', text: 'Morning digest' })
  expect(await hasUnread(paths, 'camp')).toBe(false)
})

it('still hands a job record written by an older app its unread words, and drops the ones a turn read', async () => {
  const task = await running('lake')
  await changeTasks(paths, tasks => { for (const text of ['Only sites with showers', 'Under 30,000 won']) addUnread(tasks.find(one => one.id === task.id)!, text) })
  const resume = await readResume(paths, 'lake', [])
  expect(resume.unread).toEqual(['Only sites with showers', 'Under 30,000 won'])
  await turnRecord(paths, 'lake', 'x').end({ answer: '', fellBack: false, steps: [] }, ['Only sites with showers'])
  expect((await recordOf(task.id))!.unread).toEqual(['Under 30,000 won'])
})

it('moves each bot checkpoint into its job once, renaming the folder first and keeping it', async () => {
  const job = (id: string, botId: string, goal: string, state: string) => ({ id, goal, botId, state, turns: 1, createdAt: '2026-11-30T07:00:00.000Z', updatedAt: '2026-11-30T07:00:00.000Z', approvals: [], log: [] })
  const before = JSON.stringify({ tasks: [job('t-open', 'alpha', 'Sort the seed catalogue', 'waiting'), job('t-done', 'beta', 'Label the jars', 'done')] }, null, 2)
  await writeFile(join(paths.cache, 'tasks.json'), before)
  const open = { id: 't-open' }, finished = { id: 't-done' }
  const context = (request: string) => JSON.stringify({ at: '2026-11-30T08:00:00.000Z', request, remaining: 'Two shelves left.', lastResponse: 'Half sorted.', committedActions: [{ tool: 'press', args: { target: 'Save' } }], recentResults: [{ tool: 'open_page', observation: 'Shelf 3' }] })
  await mkdir(join(paths.cache, 'checkpoints'))
  await writeFile(join(paths.cache, 'checkpoints/alpha.json'), JSON.stringify({ context: context('Sort the seed catalogue'), pending: ['Tomatoes first'] }))
  await writeFile(join(paths.cache, 'checkpoints/beta.json'), JSON.stringify({ context: context('Label the jars'), pending: ['Use red labels'] }))
  await writeFile(join(paths.cache, 'checkpoints/gamma.json'), JSON.stringify({ context: context('Nothing here'), pending: [] }))
  await writeFile(join(paths.cache, 'checkpoints/delta.json'), '{"context": broken')
  await checkpointsMoved(paths)
  await expect(stat(join(paths.cache, 'checkpoints'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await readdir(join(paths.cache, 'checkpoints.pre-step4'))).sort()).toEqual(['.moved', 'alpha.json', 'beta.json', 'delta.json', 'gamma.json'])
  expect(await readFile(join(paths.cache, 'tasks.pre-step4.json'), 'utf8')).toBe(before)
  expect(await recordOf(open.id)).toMatchObject({ next: 'Two shelves left.', last: 'Half sorted.', actions: [{ tool: 'press', args: { target: 'Save' } }], unread: ['Tomatoes first'] })
  expect(await recordOf(finished.id)).toMatchObject({ next: 'Two shelves left.', request: 'Label the jars', unread: ['Use red labels'] })
  expect((await listTasks(paths)).some(t => t.botId === 'gamma')).toBe(false)
  expect((await readResume(paths, 'alpha', [])).text).toContain('"remaining":"Two shelves left."')
  const after = await readFile(join(paths.cache, 'tasks.json'), 'utf8')
  await mkdir(join(paths.cache, 'checkpoints'))
  vi.resetModules()
  const again = await import('../src/main/record-store.js')
  await again.checkpointsMoved(paths)
  expect(await readFile(join(paths.cache, 'tasks.json'), 'utf8')).toBe(after)
})

it('a turn in a group room reads and writes only the jobs of that room, and a 1:1 turn never sees the room\'s', async () => {
  const own = await running('mir', '부산 숙소 가격 알아봐 줘')
  const grouped = await running('mir', '팀 회식 장소 골라 줘')
  await updateTask(paths, grouped.id, t => { t.room = 'room-1' })
  const alone1 = turnRecord(paths, 'mir', '부산 숙소 가격 알아봐 줘'), room1 = turnRecord(paths, 'mir', '팀 회식 장소 골라 줘', 'room-1')
  await alone1.start(); await room1.start()
  await alone1.observe('open_page', '해운대 호텔 1박 18만 원', { target: 'x' })
  await room1.observe('open_page', '을지로 고깃집 예약 가능', { target: 'y' })
  expect((await recordOf(own.id))!.actions).toEqual([{ tool: 'open_page', args: { target: 'x' } }])
  expect((await recordOf(grouped.id))!.actions).toEqual([{ tool: 'open_page', args: { target: 'y' } }])
  const inRoom = (await readResume(paths, 'mir', [], 'room-1')).text, alone = (await readResume(paths, 'mir', [])).text
  expect(inRoom).toContain('회식')
  expect(inRoom).not.toContain('부산')
  expect(alone).toContain('부산')
  expect(alone).not.toContain('회식')
})
