import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { redactSecrets } from './audit-log.js'
import { loadBots } from './bots.js'
import { extractDocumentText } from './capture/doc-extract.js'
import { teamContext, teamDone } from './company-tools.js'
import type { DelegatedTask } from './delegated-tasks.js'
import { scrubbed, SHARED_DAYS } from './friend-exchange.js'
import { shownTo, type Friend } from './friends.js'
import { changeRecordFile, readRecordFile } from './record-file.js'
import { localDay } from './schedule.js'
import type { VaultPaths } from './vault.js'

export interface SharedItem { id: string; title: string; text: string; file?: { name: string }; to: 'all' | string[]; ask?: true; at: string }
export interface SharedFor { open: string; used: string[]; gated: { title: string }[] }
export const SHARED_ITEMS = 100, SHARED_TITLE = 60, SHARED_ITEM_CHARS = 8_000, SHARED_ALL_CHARS = 24_000

const sharedPath = (paths: VaultPaths) => join(paths.cache, 'shared-info.json')
const isItem = (value: unknown): value is SharedItem => {
  const one = value as SharedItem | null
  return typeof one === 'object' && one !== null && ['id', 'title', 'text', 'at'].every(field => typeof one[field as keyof SharedItem] === 'string') && (one.to === 'all' || Array.isArray(one.to) && one.to.every(id => typeof id === 'string'))
}
export const covers = (item: SharedItem, friend: string): boolean => item.to === 'all' || item.to.includes(friend)

export async function readShared(paths: VaultPaths): Promise<SharedItem[]> {
  return (await readRecordFile(sharedPath(paths), 'items')).records.filter(isItem)
}

export async function fileText(path: string): Promise<string | undefined> {
  return (await extractDocumentText(path, { minLength: 1 }))?.trim() || undefined
}

export function shareItem(paths: VaultPaths, add: Omit<SharedItem, 'id' | 'at' | 'to' | 'ask'> & { to?: SharedItem['to']; ask?: boolean }, now: Date): Promise<SharedItem | { refused: string }> {
  const title = add.title.trim(), text = redactSecrets(add.text.trim())
  if (!title || title.length > SHARED_TITLE) return Promise.resolve({ refused: `A title holds 1 to ${SHARED_TITLE} characters.` })
  if (!text) return Promise.resolve({ refused: 'There is no text to share.' })
  if (text.length > SHARED_ITEM_CHARS) return Promise.resolve({ refused: `One item holds at most ${SHARED_ITEM_CHARS} characters; this has ${text.length}.` })
  return changeRecordFile(sharedPath(paths), 'items', stored => {
    const kept = stored.records.filter(one => !isItem(one) || one.title !== title), items = kept.filter(isItem), old = stored.records.find(one => isItem(one) && one.title === title) as SharedItem | undefined
    if (items.length >= SHARED_ITEMS) return { refused: `At most ${SHARED_ITEMS} items can be shared.` }
    const total = items.reduce((sum, one) => sum + one.text.length, text.length)
    if (total > SHARED_ALL_CHARS) return { refused: `All items together hold at most ${SHARED_ALL_CHARS} characters; this would make ${total}.` }
    const item: SharedItem = { id: randomUUID(), title, text, ...add.file ? { file: { name: add.file.name } } : {}, to: add.to ?? old?.to ?? 'all', ...add.ask ?? old?.ask ? { ask: true as const } : {}, at: now.toISOString() }
    stored.records.splice(0, stored.records.length, ...kept, item)
    return item
  })
}

export function unshareItem(paths: VaultPaths, title: string, from: { drop: string[]; everyone: string[] } | undefined): Promise<SharedItem | 'removed' | undefined> {
  return changeRecordFile(sharedPath(paths), 'items', stored => {
    const at = stored.records.findIndex(one => isItem(one) && one.title === title.trim())
    if (at < 0) return undefined
    const item = stored.records[at] as SharedItem
    const left = from && (item.to === 'all' ? from.everyone : item.to).filter(id => !from.drop.includes(id))
    if (!left?.length) { stored.records.splice(at, 1); return 'removed' }
    item.to = left
    return { ...item }
  })
}

async function workStatus(paths: VaultPaths, tasks: readonly DelegatedTask[], now: Date): Promise<string> {
  const self = (await loadBots(paths)).find(bot => bot.primary)?.id ?? ''
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - SHARED_DAYS)
  const live = await teamContext(paths, self, tasks)
  const { done } = await teamDone(paths, localDay(from), localDay(now))
  return scrubbed([live, ...done.length ? ['Finished, last two weeks:', ...done.map(line => `- ${line}`)] : []].filter(Boolean).join('\n'))
}

export async function sharedFor(paths: VaultPaths, friend: Friend, tasks: readonly DelegatedTask[], now: Date): Promise<SharedFor> {
  const mine = (await readShared(paths)).filter(item => covers(item, friend.id))
  const open = mine.filter(item => !item.ask), work = friend.scopes.includes('work') ? await workStatus(paths, tasks, now) : ''
  return {
    open: [
      work && `Work status:\n${work}`,
      ...open.map(item => `Shared item "${item.title}"${item.file ? ` (file ${item.file.name})` : ''}, ${item.at.slice(0, 10)}:\n${item.text}`),
    ].filter(Boolean).join('\n\n'),
    used: open.map(item => item.title),
    gated: mine.filter(item => item.ask).map(item => ({ title: item.title })),
  }
}

export async function gatedItem(paths: VaultPaths, friend: string, title: string): Promise<SharedItem | undefined> {
  return (await readShared(paths)).find(item => item.ask && item.title === title.trim() && covers(item, friend))
}

export interface SharedView { items: { title: string; line: string; to: string[] | null; ask: boolean; at: string }[]; work?: boolean; bots?: string[] }

export async function sharedView(paths: VaultPaths, book: readonly Friend[], friend?: Friend): Promise<SharedView> {
  const items = (await readShared(paths)).filter(item => !friend || covers(item, friend.id)).map(item => ({
    title: item.title, line: item.text.split('\n')[0]!.slice(0, 80), ask: !!item.ask, at: item.at,
    to: item.to === 'all' ? null : item.to.map(id => book.find(one => one.id === id)).filter(one => one !== undefined).map(one => one.owner === one.name ? one.owner : `${one.owner}(${one.name})`),
  }))
  return friend ? { items, work: friend.scopes.includes('work'), bots: shownTo(friend, await loadBots(paths)).map(bot => bot.name) } : { items }
}
