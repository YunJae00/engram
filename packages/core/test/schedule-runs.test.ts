import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { BotTask } from '../src/bots.js'
import { endRun, noteRuns, readRuns, type RunLine } from '../src/schedule-runs.js'
import { scheduleTool } from '../src/schedule-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const at = (d: number, h: number, min = 0) => new Date(2026, 11, d, h, min).toISOString()
const line = (task: string, d: number, state: RunLine['state'], extra: Partial<RunLine> = {}): RunLine => ({ task, bot: 'bot-1', what: '빵집 밀가루 주문량 확인', due: at(d, 7, 40), at: at(d, 7, 41), state, ...extra })

it('keeps the newest 400 lines and turns only the matching started line into its end', async () => {
  const paths = await initVault(await tmpVaultRoot('runs-cap'), { git: false })
  await noteRuns(paths, Array.from({ length: 430 }, (_, n) => ({ ...line('t1', 1, 'done'), at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString() })))
  const kept = await readRuns(paths)
  expect(kept).toHaveLength(400)
  expect(kept[0]!.at).toBe(new Date(Date.UTC(2026, 0, 1) + 30 * 60_000).toISOString())
  await noteRuns(paths, [line('t2', 3, 'started'), line('t3', 3, 'started')])
  await endRun(paths, 't2', at(3, 7, 41), 'stopped')
  expect((await readRuns(paths)).slice(-2).map(one => one.state)).toEqual(['stopped', 'started'])
})

it('a line that fails its check is left out of what is read and kept in the file; a file that is not JSON reads as empty and is kept as a copy before the next write', async () => {
  const paths = await initVault(await tmpVaultRoot('runs-tolerant'), { git: false })
  await mkdir(paths.cache, { recursive: true })
  const file = join(paths.cache, 'schedule-runs.json')
  const odd = { task: 't1', bot: 'bot-1', what: '시간 없는 줄', state: 'done' }
  await writeFile(file, JSON.stringify({ runs: [odd, line('t1', 2, 'done')] }))
  expect(await readRuns(paths)).toEqual([line('t1', 2, 'done')])
  await noteRuns(paths, [line('t1', 3, 'done')])
  expect((JSON.parse(await readFile(file, 'utf8')) as { runs: unknown[] }).runs[0]).toEqual(odd)
  await writeFile(file, '{"runs": [')
  expect(await readRuns(paths)).toEqual([])
  await noteRuns(paths, [line('t1', 4, 'done')])
  expect((await readdir(paths.cache)).some(name => name.startsWith('schedule-runs.json.corrupt-'))).toBe(true)
  expect(await readRuns(paths)).toEqual([line('t1', 4, 'done')])
})

it('list gives each kept item its next time, last state, passed-over count and last five lines, and items that are gone under earlier with their text', async () => {
  const flour: BotTask = { id: 't1', name: '밀가루', goal: '빵집 밀가루 주문량 확인', since: at(1, 6), lastRunAt: at(10, 13, 5), schedule: { days: [1, 2, 3, 4, 5], hour: 7, minute: 40 } }
  const lines = [
    ...[1, 2, 3, 4].map(d => line('t1', d, 'done')),
    line('t1', 7, 'failed'),
    line('t1', 8, 'missed', { at: at(10, 13, 5) }), line('t1', 9, 'missed', { at: at(10, 13, 5) }),
    line('t1', 10, 'done', { at: at(10, 13, 5), late: true, missed: 2 }),
    { task: 'gone', bot: 'bot-1', what: '세탁소 들르기 알려줘', due: at(5, 18, 30), at: at(6, 10), state: 'done' as const, late: true as const },
  ]
  const tool = scheduleTool({ list: async () => [flour], runs: async () => lines, add: async () => { throw new Error('not here') }, remove: async () => false, change: async () => false, now: () => new Date(2026, 11, 11, 8, 0) })
  const listed = JSON.parse(await tool.run({ action: 'list' }, { task: '' }) as string)
  expect(listed.scheduled[0]).toEqual({
    id: 't1', what: '빵집 밀가루 주문량 확인', when: 'weekdays 07:40', next: '12-14 07:40', lastState: 'done', missed: 2,
    runs: ['12-04 07:41 done', '12-07 07:41 failed', '12-08 07:40 missed', '12-09 07:40 missed', '12-10 13:05 done, late for 12-10 07:40'],
  })
  expect(listed.earlier).toEqual([{ what: '세탁소 들르기 알려줘', run: '12-06 10:00 done, late for 12-05 18:30' }])
})

it('a task from before the history keeps its last run in the list', async () => {
  const old: BotTask = { id: 't1', name: '빵', goal: '식빵 굽는 시간', lastRunAt: at(4, 6), schedule: { days: [5], hour: 6, minute: 0 } }
  const tool = scheduleTool({ list: async () => [old], runs: async () => [], add: async () => { throw new Error('not here') }, remove: async () => false, change: async () => false, now: () => new Date(2026, 11, 6, 8, 0) })
  expect(JSON.parse(await tool.run({ action: 'list' }, { task: '' }) as string).scheduled[0]).toEqual({ id: 't1', what: '식빵 굽는 시간', when: 'Fri 06:00', next: '12-11 06:00', lastRun: '12-04 06:00' })
})

it('the list of twelve kept items with full histories and ten earlier lines stays under 4,000 characters', async () => {
  const tasks: BotTask[] = Array.from({ length: 12 }, (_, n) => ({ id: `task-mj${n}abcd-${n}f3a`, name: '밀가루', goal: `빵집 밀가루 주문량 확인하고 모자라면 알려줘 ${n}`, since: at(1, 6), schedule: { days: [1, 2, 3, 4, 5], hour: 7, minute: 40 } }))
  const lines = tasks.flatMap(task => [line(task.id, 7, 'missed'), line(task.id, 8, 'missed'), line(task.id, 9, 'done', { late: true, missed: 2 }), line(task.id, 10, 'failed'), line(task.id, 11, 'done')])
  const gone = Array.from({ length: 10 }, (_, n) => line(`gone-${n}`, 5, 'done', { what: `지난 일 ${n}` }))
  const tool = scheduleTool({ list: async () => tasks, runs: async () => [...gone, ...lines], add: async () => { throw new Error('not here') }, remove: async () => false, change: async () => false, now: () => new Date(2026, 11, 11, 12, 0) })
  const text = await tool.run({ action: 'list' }, { task: '' }) as string
  expect(JSON.parse(text).scheduled[0].runs).toHaveLength(5)
  expect(text.length).toBeLessThan(4000)
})
