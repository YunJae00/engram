import { join } from 'node:path'
import type { Outcome, Refusal } from './friend-link.js'
import { changeRecordFile, readRecordFile } from './record-file.js'
import type { Draft } from './relay.js'
import type { VaultPaths } from './vault.js'

export type InboxState = 'received' | 'answered' | 'refused'
export interface InboxEntry { from: string; id: string; at: number; state: InboxState; question: string; files?: string[]; bot?: string; answer?: string; reason?: Refusal; acked?: boolean; ended?: number }
export const INBOX_OPEN = 50, INBOX_KEPT = 200, INBOX_MS = 7 * 86_400_000

const inboxPath = (paths: VaultPaths) => join(paths.cache, 'friend-inbox.json')
const isInbox = (value: unknown): value is InboxEntry => {
  const one = value as InboxEntry | null
  return typeof one === 'object' && one !== null && typeof one.from === 'string' && typeof one.id === 'string' && typeof one.question === 'string' && Number.isFinite(one.at) && ['received', 'answered', 'refused'].includes(one.state)
}
const same = (one: InboxEntry, from: string, id: string) => one.from === from && one.id === id

export async function readInbox(paths: VaultPaths): Promise<InboxEntry[]> {
  return (await readRecordFile(inboxPath(paths), 'entries')).records.filter(isInbox)
}

const changeInbox = <T>(paths: VaultPaths, work: (entries: InboxEntry[], all: unknown[]) => T): Promise<T> => changeRecordFile(inboxPath(paths), 'entries', stored => work(stored.records.filter(isInbox), stored.records))

export function keepInbox(paths: VaultPaths, entry: InboxEntry, now: number): Promise<InboxEntry> {
  return changeInbox(paths, (entries, all) => {
    const known = entries.find(one => same(one, entry.from, entry.id))
    if (known) return { ...known }
    const kept = entry.state === 'received' && entries.filter(one => one.from === entry.from && one.state === 'received').length >= INBOX_OPEN ? { ...entry, state: 'refused' as const, reason: 'rate' as const, ended: now } : entry
    all.push(kept)
    const gone = new Set(entries.filter(one => one.acked && (one.ended ?? 0) + INBOX_MS <= now))
    const theirs = entries.filter(one => one.from === entry.from && !gone.has(one))
    for (const one of theirs.filter(each => each.state !== 'received').slice(0, Math.max(0, theirs.length + 1 - INBOX_KEPT))) gone.add(one)
    for (let at = all.length - 1; at >= 0; at--) if (gone.has(all[at] as InboxEntry)) all.splice(at, 1)
    return { ...kept }
  })
}

export function endInbox(paths: VaultPaths, from: string, id: string, outcome: Outcome, now: number): Promise<InboxEntry | undefined> {
  return changeInbox(paths, entries => {
    const entry = entries.find(one => same(one, from, id))
    if (!entry || entry.state !== 'received') return undefined
    Object.assign(entry, 'answer' in outcome ? { state: 'answered', answer: outcome.answer } : { state: 'refused', reason: outcome.refused }, { ended: now })
    return { ...entry }
  })
}

export async function ackInbox(paths: VaultPaths, from: string, id: string): Promise<void> {
  if (!(await readInbox(paths)).some(one => same(one, from, id) && one.state !== 'received' && !one.acked)) return
  await changeInbox(paths, entries => { for (const one of entries) if (same(one, from, id) && one.state !== 'received') one.acked = true })
}

export async function dropInbox(paths: VaultPaths, from: string): Promise<void> {
  if (!(await readInbox(paths)).some(one => one.from === from)) return
  await changeInbox(paths, (_entries, all) => { for (let at = all.length - 1; at >= 0; at--) if (isInbox(all[at]) && (all[at] as InboxEntry).from === from) all.splice(at, 1) })
}

export const unacked = (entries: readonly InboxEntry[], from: string): InboxEntry[] => entries.filter(one => one.from === from && one.state !== 'received' && !one.acked)

export const outcomeOf = (entry: InboxEntry): Outcome => entry.state === 'answered' ? { answer: entry.answer ?? '' } : { refused: entry.reason ?? 'no_answer' }

export const answerDraft = (entry: InboxEntry, now: number): Draft => ({ id: `a:${entry.id}`, to: entry.from, kind: 'answer', re: entry.id, at: now, ttl: INBOX_MS, body: JSON.stringify(outcomeOf(entry)) })

export const waitingDraft = (entry: Pick<InboxEntry, 'from' | 'id'>, id: string, now: number): Draft => ({ id, to: entry.from, kind: 'state', re: entry.id, at: now, ttl: 0, body: JSON.stringify({ state: 'waiting' }) })
