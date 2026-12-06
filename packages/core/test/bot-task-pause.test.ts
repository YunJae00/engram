import { describe, expect, it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addBotTask, createBot, loadBots, markBotTask } from '../src/bots.js'
import { owed } from '../src/schedule.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

type Json = Record<string, unknown> & { id: string }

async function setup() {
  const paths = await initVault(await tmpVaultRoot('bot-task-pause'), { git: false })
  const bot = await createBot(paths, { name: '하루' })
  const other = await createBot(paths, { name: '보라' })
  const water = await addBotTask(paths, bot.id, { name: '화분', goal: '화분 물 주기 알림', schedule: { days: [2, 5], hour: 18, minute: 30 } }, new Date(2026, 9, 1, 12, 0))
  const loose = await addBotTask(paths, bot.id, { name: '메모', goal: '장보기 목록 확인' }, new Date(2026, 9, 1, 12, 5))
  await addBotTask(paths, other.id, { name: '우편', goal: '우편함 확인' }, new Date(2026, 9, 1, 12, 10))
  const file = join(paths.cache, 'bots.json')
  const raw = () => readFile(file, 'utf8')
  const parsed = async () => JSON.parse(await raw()) as { bots: (Json & { tasks: Json[] })[] }
  const setPaused = async (taskId: string, paused: boolean) => {
    const stored = await parsed()
    for (const task of stored.bots.flatMap(one => one.tasks)) if (task.id === taskId) { if (paused) task['paused'] = true; else delete task['paused'] }
    await writeFile(file, JSON.stringify(stored, null, 2))
  }
  const taskOf = async (taskId: string) => (await parsed()).bots.find(one => one.id === bot.id)!.tasks.find(task => task.id === taskId)!
  return { paths, bot, water, loose, raw, parsed, setPaused, taskOf }
}

describe('a paused kept task', () => {
  it('keeps its pause through every write to it and to its neighbours, and a resumed one owes only what came after its last run', async () => {
    const { paths, bot, water, loose, setPaused, taskOf } = await setup()
    await setPaused(water.id, true)
    const original = await taskOf(water.id)
    await markBotTask(paths, bot.id, loose.id, { lastRunAt: new Date(2026, 9, 2, 9, 0).toISOString() })
    expect(await taskOf(water.id)).toEqual(original)
    await markBotTask(paths, bot.id, water.id, { seen: ['잎.jpg'] })
    expect(await taskOf(water.id)).toEqual({ ...original, seen: ['잎.jpg'] })
    await addBotTask(paths, bot.id, { name: '책', goal: '반납일 알림', schedule: { days: [], hour: 10, minute: 0, on: '2026-10-20' } })
    expect((await taskOf(water.id))['paused']).toBe(true)
    expect(Object.hasOwn(await taskOf(loose.id), 'paused')).toBe(false)
    await setPaused(water.id, false)
    const resumed = (await loadBots(paths)).find(one => one.id === bot.id)!.tasks!.find(task => task.id === water.id)!
    expect(resumed.paused).toBeUndefined()
    const found = owed(resumed.schedule!, resumed.lastRunAt ?? resumed.since, new Date(2026, 9, 9, 19, 0))
    expect(found?.due).toEqual(new Date(2026, 9, 9, 18, 30))
    expect(found?.missed).toEqual([new Date(2026, 9, 2, 18, 30), new Date(2026, 9, 6, 18, 30)])
  })

  it('a write naming a missing room or task, or a task without a name, goal or readable schedule, leaves the file byte for byte', async () => {
    const { paths, bot, water, raw } = await setup()
    const bytes = await raw()
    for (const [botId, taskId] of [['', water.id], [bot.id, ''], ['없는방', water.id], [bot.id, '없는일']]) {
      await markBotTask(paths, botId!, taskId!, { lastRunAt: new Date(2026, 9, 3).toISOString() })
      expect(await raw()).toBe(bytes)
    }
    await expect(addBotTask(paths, '없는방', { name: '빨래', goal: '빨래 걷기' })).rejects.toThrow('no such bot')
    await expect(addBotTask(paths, bot.id, { name: '  ', goal: '빨래 걷기' })).rejects.toThrow('a task needs a name')
    await expect(addBotTask(paths, bot.id, { name: '빨래', goal: '' })).rejects.toThrow('a task needs a goal')
    for (const schedule of [{ days: [8], hour: 9, minute: 0 }, { days: [1], hour: 24, minute: 0 }, { days: [], hour: 9, minute: 0, on: '내일' }]) {
      await expect(addBotTask(paths, bot.id, { name: '빨래', goal: '빨래 걷기', schedule })).rejects.toThrow('a schedule needs days')
    }
    expect(await raw()).toBe(bytes)
  })
})
