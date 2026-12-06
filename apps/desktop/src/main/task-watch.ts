import { createHash } from 'node:crypto'
import type { TaskWatch, VaultPaths } from 'core'
import { peekToasts } from './notification-watch.js'
import { officeAgentTools } from './office-live.js'
import { loadSettings } from './settings.js'
import { peekFiles, type WatchItem } from './watch-files.js'

export const WATCHABLE = ['files', 'notifications', 'outlook_mail', 'outlook_calendar']
const LOOK_MS = 60_000

function listed(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value !== 'object' || value === null) return []
  const record = value as Record<string, unknown>
  if (typeof record['id'] === 'string') return [record]
  const inner = Object.values(record).find(one => Array.isArray(one) || (typeof one === 'object' && one !== null))
  return inner === undefined ? [] : listed(inner)
}

export function watchKeys(raw: string): WatchItem[] {
  return listed(JSON.parse(raw)).map(item => {
    const id = typeof item === 'object' && item !== null ? (item as Record<string, unknown>)['id'] : undefined
    return typeof id === 'string' && id ? { key: id, id } : { key: createHash('sha1').update(JSON.stringify(item)).digest('hex') }
  })
}

export async function peekWatch(paths: VaultPaths, watch: TaskWatch): Promise<WatchItem[] | null> {
  if (!WATCHABLE.includes(watch.tool)) return null
  if (watch.tool === 'files') return peekFiles(paths, watch.args['folder'])
  if (watch.tool === 'notifications') return peekToasts(watch.args)
  const settings = await loadSettings()
  if (settings.computerUse !== true) return null
  const app = watch.tool.split('_')[0] ?? ''
  if (settings.appsOff.some(one => one.app.includes(app) || one.label.toLowerCase().includes(app))) return null
  const tool = officeAgentTools('standing-watch', []).find(one => one.name === watch.tool)
  if (!tool) return null
  return watchKeys(await tool.run(watch.args, { task: 'Look for new items', signal: AbortSignal.timeout(LOOK_MS) }))
}
