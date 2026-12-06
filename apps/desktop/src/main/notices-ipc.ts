import { keptItem, loadBots, removeBotTask, type VaultPaths } from 'core'
import { broadcast } from './engine-health.js'

export async function removeScheduled(paths: VaultPaths, id: string): Promise<boolean> {
  const bot = (await loadBots(paths)).find(one => (one.tasks ?? []).some(task => task.id === id && keptItem(task)))
  if (!bot) return false
  await removeBotTask(paths, bot.id, id)
  broadcast({ type: 'bots:changed' })
  broadcast({ type: 'notices:changed' })
  return true
}

