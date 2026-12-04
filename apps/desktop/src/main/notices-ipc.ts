import { loadBots, removeBotTask, scheduleWords, type VaultPaths } from 'core'
import type { ScheduledDto } from '../shared/types.js'
import { broadcast } from './engine-health.js'

async function scheduledTasks(paths: VaultPaths): Promise<ScheduledDto[]> {
  return (await loadBots(paths)).flatMap(bot => (bot.tasks ?? [])
    .filter(task => task.schedule && !task.routineId)
    .map(task => ({ id: task.id, botId: bot.id, name: task.name, goal: task.goal, when: scheduleWords(task.schedule!), ...(task.lastRunAt ? { lastRunAt: task.lastRunAt } : {}) })))
}

export async function removeScheduled(paths: VaultPaths, id: string): Promise<boolean> {
  const task = (await scheduledTasks(paths)).find(one => one.id === id)
  if (!task) return false
  await removeBotTask(paths, task.botId, id)
  broadcast({ type: 'bots:changed' })
  broadcast({ type: 'notices:changed' })
  return true
}

