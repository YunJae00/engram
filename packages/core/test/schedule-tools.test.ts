import { expect, it } from 'vitest'
import { scheduleTool, type KeptTask, type ScheduleDeps } from '../src/schedule-tools.js'
import * as scheduleTools from '../src/schedule-tools.js'
import type { BotTask } from '../src/bots.js'

function kept(now = new Date(2026, 9, 19, 10, 0)) {
  const tasks: BotTask[] = []
  const deps: ScheduleDeps = {
    list: async () => tasks,
    add: async (input) => { const task = { id: `t${tasks.length + 1}`, ...input }; tasks.push(task); return task },
    remove: async (id) => { const at = tasks.findIndex((task) => task.id === id); if (at < 0) return false; tasks.splice(at, 1); return true }, change: async () => false,
    now: () => now,
  }
  return { tasks, tool: scheduleTool(deps) }
}

it('keeps a repeat and a one-day request, lists them in words, and removes one by id', async () => {
  const { tasks, tool } = kept()
  expect(await tool.run({ action: 'add', what: 'Sum up my mail', time: '9:00', days: [1, 2, 3, 4, 5] }, { task: '' })).toContain('weekdays 09:00')
  expect(await tool.run({ action: 'add', what: 'Remind me to call', time: '15:30', date: '2026-10-20' }, { task: '' })).toContain('2026-10-20 15:30, once')
  expect(tasks.map((task) => task.schedule)).toEqual([{ days: [1, 2, 3, 4, 5], hour: 9, minute: 0 }, { days: [], hour: 15, minute: 30, on: '2026-10-20' }])
  expect(JSON.parse(await tool.run({ action: 'list' }, { task: '' }) as string).scheduled).toHaveLength(2)
  await tool.run({ action: 'remove', id: 't1' }, { task: '' })
  expect(tasks.map((task) => task.goal)).toEqual(['Remind me to call'])
})

it('refuses what cannot run: no time, no day, a moment already gone, an id that is not kept', async () => {
  const { tool } = kept()
  await expect(tool.run({ action: 'add', what: 'x', time: '25:00', days: [1] }, { task: '' })).rejects.toThrow('HH:MM')
  await expect(tool.run({ action: 'add', what: 'x', time: '09:00' }, { task: '' })).rejects.toThrow('days')
  await expect(tool.run({ action: 'add', what: 'x', time: '09:00', date: '2026-10-19' }, { task: '' })).rejects.toThrow('passed')
  await expect(tool.run({ action: 'remove', id: 'nope' }, { task: '' })).rejects.toThrow('list')
})

it('keeps a repeat every so many minutes and a listing to look at first, only from what the host can watch', async () => {
  const tasks: BotTask[] = []
  const tool = scheduleTool({ list: async () => tasks, add: async (input) => { const task = { id: 't1', ...input }; tasks.push(task); return task }, remove: async () => false, change: async () => false, watchable: ['outlook_mail'] })
  expect(await tool.run({ action: 'add', what: 'Sort my new mail into to-dos', every: 15, onlyWhenNew: { tool: 'outlook_mail', args: { folder: 'inbox' } } }, { task: '' })).toContain('every day every 15 min from 00:00')
  expect(tasks[0]).toMatchObject({ schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 0, minute: 0, every: 15 }, watch: { tool: 'outlook_mail', args: { folder: 'inbox' } } })
  await expect(tool.run({ action: 'add', what: 'x', every: 15, onlyWhenNew: { tool: 'file_read' } }, { task: '' })).rejects.toThrow('outlook_mail')
  await expect(tool.run({ action: 'add', what: 'x', every: 1 }, { task: '' })).rejects.toThrow('every')
  await expect(kept().tool.run({ action: 'add', what: 'x', every: 15, onlyWhenNew: { tool: 'outlook_mail' } }, { task: '' })).rejects.toThrow('Nothing can be watched')
})

it('on the person\'s own thread a kept schedule comes back as facts and ends no turn: the lead writes the one confirming line; list and remove go on as before', async () => {
  const tasks: BotTask[] = []
  const tool = scheduleTool({ list: async () => tasks, add: async (input) => { const task = { id: 't1', ...input }; tasks.push(task); return task }, remove: async () => true, change: async () => false, now: () => new Date(2026, 10, 16, 10, 0) })
  const added = JSON.parse(await tool.run({ action: 'add', what: '화분 물 주기 알려줘', time: '07:30', days: [3] }, { task: '' }) as string)
  expect(added.scheduled).toMatchObject({ id: 't1', what: '화분 물 주기 알려줘' })
  expect(tasks[0]).toMatchObject({ goal: '화분 물 주기 알려줘', schedule: { days: [3], hour: 7, minute: 30 } })
  expect(tool.closes).toBeUndefined()
  expect(kept().tool.closes).toBeUndefined()
  expect(JSON.parse(await tool.run({ action: 'list' }, { task: '' }) as string).scheduled[0]).toMatchObject({ what: '화분 물 주기 알려줘', when: 'Wed 07:30' })
  expect(tool.description).toBe('Keep work to run by itself at a local time, once on a date or on given days, maybe repeating, or when something new appears. list: what is kept, whose, how it ran. run: once now.')
  expect(tool.description).toBe(kept().tool.description)
})

it('a kept request is paused, resumed or run now by its id from the list, which says whose it is and that it is paused; the call returns a fact and an unknown id is refused', async () => {
  const tasks: KeptTask[] = [{ id: 'k-loom', name: '실 재고', goal: '베틀 실 재고 세기', schedule: { days: [2], hour: 18, minute: 0 }, owner: '직조공', paused: true }, { id: 'k-dye', name: '염료', goal: '쪽 염료 상태 보기', schedule: { days: [5], hour: 8, minute: 20 }, owner: '염색가' }]
  const asked: string[] = []
  const tool = scheduleTool({ list: async () => tasks, add: async () => { throw new Error('not here') }, remove: async () => false, change: async (id, to) => { asked.push(`${to} ${id}`); return tasks.some(one => one.id === id) }, now: () => new Date(2026, 3, 7, 9, 0) })
  expect(JSON.parse(await tool.run({ action: 'list' }, { task: '' }) as string).scheduled).toEqual([
    { id: 'k-loom', owner: '직조공', what: '베틀 실 재고 세기', paused: true, when: 'Tue 18:00', next: '04-07 18:00' },
    { id: 'k-dye', owner: '염색가', what: '쪽 염료 상태 보기', when: 'Fri 08:20', next: '04-10 08:20' },
  ])
  expect(await Promise.all(['resume k-loom', 'pause k-dye', 'run k-dye'].map(async one => JSON.parse(await tool.run({ action: one.split(' ')[0], id: one.split(' ')[1] }, { task: '' }) as string)))).toEqual([{ resumed: 'k-loom' }, { paused: 'k-dye' }, { started: 'k-dye' }])
  await expect(tool.run({ action: 'run', id: 'k-gone' }, { task: '' })).rejects.toThrow('No scheduled task has that id')
  await expect(tool.run({ action: 'pause' }, { task: '' })).rejects.toThrow('No scheduled task has that id')
  await expect(tool.run({ action: 'snooze', id: 'k-dye' }, { task: '' })).rejects.toThrow('action is one of add, list, remove, pause, resume, run.')
  expect(asked).toEqual(['resume k-loom', 'pause k-dye', 'run k-dye', 'run k-gone'])
  expect((tool.argsSchema as { properties: { action: { enum: string[] } } }).properties.action.enum).toEqual(['add', 'list', 'remove', 'pause', 'resume', 'run'])
})

it('a weekly or daily ask with a time reaches the schedule tool in the model\'s own call however it is worded: no host matcher reads the words and each goal is kept as the call gave it', async () => {
  const company = await import('../src/company-tools.js')
  for (const gone of ['takesCompanyLane', 'isDutyAsk', 'isDutyCancel']) expect(Object.keys(company)).not.toContain(gone)
  const { tasks, tool } = kept(new Date(2026, 10, 18, 9, 0))
  const asks = ['매주 화요일 아침 7시에 등대 개방 시간 알려줘', '매일 저녁 8시 반에 항구 물때 챙겨 줘', '평일마다 오전 10시에 배편 시간 알려주세요']
  for (const what of asks) await tool.run({ action: 'add', what, time: '07:00', days: [2] }, { task: '' })
  expect(tasks.map(task => task.goal)).toEqual(asks)
  expect(Object.keys(scheduleTools)).not.toContain('plainSchedule')
})

it('with a fake clock the real schedule tool lists what is kept and removes the id it listed, and nothing else removes one', async () => {
  const { tasks, tool } = kept(new Date(2026, 10, 18, 9, 0))
  await tool.run({ action: 'add', what: '셔틀 시간 알려줘', time: '07:40', days: [1, 2, 3, 4, 5] }, { task: '' })
  await tool.run({ action: 'add', what: '가계부 정리해줘', time: '22:00', days: [4] }, { task: '' })
  const listed = JSON.parse(await tool.run({ action: 'list' }, { task: '' }) as string).scheduled as { id: string; what: string }[]
  expect(listed.map(one => one.what)).toEqual(['셔틀 시간 알려줘', '가계부 정리해줘'])
  expect(tasks).toHaveLength(2)
  await tool.run({ action: 'remove', id: listed[1]!.id }, { task: '' })
  expect(tasks.map(task => task.goal)).toEqual(['셔틀 시간 알려줘'])
})

it('no host sentence confirms a schedule: every add and every list comes back as the same facts for every caller, with no Korean the host wrote', async () => {
  const tasks: BotTask[] = []
  const tool = scheduleTool({ list: async () => tasks, add: async (input) => { const task = { id: `t${tasks.length + 1}`, ...input }; tasks.push(task); return task }, remove: async () => true, change: async () => false, now: () => new Date(2026, 10, 16, 10, 0) })
  const add = (what: string, time: string, days: number[]) => tool.run({ action: 'add', what, time, days }, { task: '' }).then(out => JSON.parse(out as string) as { scheduled: { what: string } })
  for (const [what, time, days] of [['신착 도서 정리해줘', '09:00', [1]], ['가계부 정리해 줘', '15:30', [2]], ['걸음 수 알려줘', '09:15', [0, 1, 2, 3, 4, 5, 6]]] as const) expect((await add(what, time, [...days])).scheduled.what).toBe(what)
  expect(tasks[0]).toMatchObject({ goal: '신착 도서 정리해줘', schedule: { days: [1], hour: 9, minute: 0 } })
  expect(JSON.parse(await tool.run({ action: 'list' }, { task: '' }) as string).scheduled.map((one: { when: string }) => one.when)).toEqual(['Mon 09:00', 'Tue 15:30', 'every day 09:15'])
  expect(JSON.parse(await tool.run({ action: 'remove', id: 't1' }, { task: '' }) as string)).toEqual({ removed: 't1' })
})

it('measures the tool as the lead is given it: description, argument texts and a list of twelve kept items each with a last run', async () => {
  const tasks: BotTask[] = Array.from({ length: 12 }, (_, n) => ({ id: `task-mj${n}abcd-${n}f3a`, name: '밀가루', goal: `빵집 밀가루 주문량 확인하고 모자라면 알려줘 ${n}`, schedule: { days: [1, 2, 3, 4, 5], hour: 7, minute: 40 }, lastRunAt: '2026-12-04T22:40:12.000Z' }))
  const tool = scheduleTool({ list: async () => tasks, add: async () => { throw new Error('not here') }, remove: async () => false, change: async () => false, watchable: ['notifications'] })
  const texts = (schema: unknown): string[] => !schema || typeof schema !== 'object' ? [] : Object.entries(schema).flatMap(([key, value]) => key === 'description' && typeof value === 'string' ? [value] : texts(value))
  expect({ description: tool.description.length, args: texts(tool.argsSchema).map(text => text.length), list: (await tool.run({ action: 'list' }, { task: '' }) as string).length }).toEqual({ description: 178, args: [50, 15, 23, 21, 41, 116], list: 1605 })
})
