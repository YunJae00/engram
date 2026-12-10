import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { addBotTask, loadBots, SEEN_CAP, type BotTask, type ScheduleDeps, type TaskWatch, type VaultPaths } from 'core'
import { inBoxPath, placedBy, type Placed } from './file-move.js'

export const WATCHABLE = ['files', 'notifications', 'outlook_mail', 'outlook_calendar']

export interface WatchItem { key: string; id?: string; about?: string; made?: Placed }
export type Peek = (watch: TaskWatch) => Promise<WatchItem[] | null>
export const EVENT_TASKS = 5
const FIELD_CHARS = 80
const ABOUT_CHARS = 240

export function aboutItem(fields: Record<string, unknown>): string | undefined {
  const parts = Object.entries(fields).flatMap(([name, value]) => name !== 'id' && ['string', 'number', 'boolean'].includes(typeof value) && String(value).trim() ? [{ name, value: String(value).replace(/\s+/g, ' ').trim() }] : [])
  let left = ABOUT_CHARS - parts.reduce((sum, part) => sum + part.name.length + 3, -2)
  const room = new Map<number, number>()
  parts.map((part, at) => ({ at, length: Math.min(part.value.length, FIELD_CHARS) })).sort((a, b) => a.length - b.length).forEach((part, done) => {
    const take = Math.max(0, Math.min(part.length, Math.floor(left / (parts.length - done))))
    room.set(part.at, take)
    left -= take
  })
  const shown = parts.flatMap((part, at) => room.get(at) ? [`${part.name} ${part.value.slice(0, room.get(at))}`] : [])
  return shown.length ? shown.join('; ') : undefined
}

async function folderOf(paths: VaultPaths, folder: unknown): Promise<{ root: string; real: string }> {
  try { return await inBoxPath(paths, folder) } catch {
    throw new Error(`Only a folder inside their own files can be watched, not ${typeof folder === 'string' ? folder : 'that'}.`)
  }
}

export async function peekFiles(paths: VaultPaths, folder: unknown): Promise<WatchItem[]> {
  const { real } = await folderOf(paths, folder)
  const entries = await readdir(real, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'ENOENT' ? `There is no folder ${String(folder)} in their files.` : error.code === 'ENOTDIR' ? `${String(folder)} is a file, not a folder.` : `${String(folder)} could not be read.`)
  })
  return entries.filter(entry => entry.isFile() && !entry.name.startsWith('.')).map(entry => { const made = placedBy(join(real, entry.name)); return { key: entry.name, id: entry.name, ...(made ? { made } : {}) } })
}

export async function keepTask(paths: VaultPaths, botId: string, input: Parameters<ScheduleDeps['add']>[0], peek: Peek, now: Date = new Date()): Promise<BotTask> {
  if (!input.watch) return addBotTask(paths, botId, input, now)
  let watch = input.watch
  if (watch.tool === 'files') {
    const { root, real } = await folderOf(paths, watch.args['folder'])
    watch = { tool: 'files', args: { folder: relative(root, real).split(sep).join('/') } }
  }
  const events = ((await loadBots(paths)).find(bot => bot.id === botId)?.tasks ?? []).filter(task => task.watch && !task.schedule)
  if (!input.schedule && events.length >= EVENT_TASKS) throw new Error(`${EVENT_TASKS} things are already watched here; remove one first.`)
  const items = await peek(watch)
  if (!items) throw new Error('That could not be looked at now, so nothing was kept.')
  if (items.length > SEEN_CAP) throw new Error(`That holds more than ${SEEN_CAP} items; watch a smaller folder.`)
  return addBotTask(paths, botId, { ...input, watch, seen: items.map(item => item.key) }, now)
}
