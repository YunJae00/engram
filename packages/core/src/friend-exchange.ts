import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { redactSecrets } from './audit-log.js'
import { loadBots } from './bots.js'
import { teamContext, teamDone } from './company-tools.js'
import type { DelegatedTask } from './delegated-tasks.js'
import { QUESTION_CHARS, type FriendFile, type Outcome, type Refusal } from './friend-link.js'
import type { Friend } from './friends.js'
import { changeRecordFile, readRecordFile } from './record-file.js'
import type { Draft, Envelope } from './relay.js'
import { localDay } from './schedule.js'
import type { VaultPaths } from './vault.js'

export type Guarded = 'removed' | 'blocked' | 'rate' | 'too_long' | 'not_shared' | 'hidden'
export const RATE_MINUTE = 10, RATE_DAY = 200, SHARED_DAYS = 14, LOG_LIST = 200, LOG_CHARS = 2_000, FILE_COUNT = 3, FILE_BYTES = 524_288, FILES_BYTES = 1_048_576, DAY_BYTES = 20_971_520

export function guard(friend: Friend | undefined, question: string, now: Date, lastMinute: readonly number[]): Guarded | undefined {
  if (!friend || friend.status === 'pending') return 'removed'
  if (friend.status !== 'active') return 'blocked'
  const today = friend.day?.date === localDay(now) ? friend.day.asked : 0
  if (lastMinute.filter(at => at > now.getTime() - 60_000).length >= RATE_MINUTE || today >= RATE_DAY) return 'rate'
  if (question.length > QUESTION_CHARS) return 'too_long'
  return undefined
}

export function fileGuard(friend: Pick<Friend, 'day'>, files: readonly { name: string; size: number }[], now: Date, nameError: (name: string, size: number) => string | null): 'file_refused' | undefined {
  if (!files.length) return undefined
  const total = files.reduce((sum, one) => sum + one.size, 0), today = friend.day?.date === localDay(now) ? friend.day.bytes ?? 0 : 0
  if (files.length > FILE_COUNT || files.some(one => one.size > FILE_BYTES) || total > FILES_BYTES || today + total > DAY_BYTES || files.some(one => nameError(one.name, one.size) !== null)) return 'file_refused'
  return undefined
}

const PATH = /(?<![\w:/.\\])(?:~|\/|[A-Za-z]:\\)[^\s'"()<>]*/g
const FILE = /(?<![\w/.:\\-])[^\s/\\'"()<>[\]]+\.[A-Za-z][A-Za-z0-9]{0,4}\b/g
export const scrubbed = (text: string): string => redactSecrets(text).replace(PATH, '[path]').replace(FILE, '[file]')

export async function sharedWith(paths: VaultPaths, friend: Friend, tasks: readonly DelegatedTask[], now: Date): Promise<string> {
  if (!friend.scopes.includes('work')) return ''
  const self = (await loadBots(paths)).find(bot => bot.primary)?.id ?? ''
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - SHARED_DAYS)
  const live = await teamContext(paths, self, tasks)
  const { done } = await teamDone(paths, localDay(from), localDay(now))
  return scrubbed([live, ...done.length ? ['Finished, last two weeks:', ...done.map(line => `- ${line}`)] : []].filter(Boolean).join('\n'))
}

export interface Exchange { at: string; friend: string; name: string; direction: 'asked' | 'answered'; question: string; answer?: string; files?: { name: string; size: number }[]; state: string; key?: string }

const logPath = (paths: VaultPaths) => join(paths.cache, 'friend-log.jsonl')
const writing = new Map<string, Promise<unknown>>()
function queued<T>(paths: VaultPaths, work: () => Promise<T>): Promise<T> {
  const file = logPath(paths), run = (writing.get(file) ?? Promise.resolve()).then(work)
  writing.set(file, run.catch(() => undefined))
  return run
}
const cut = (text: string) => redactSecrets(text).slice(0, LOG_CHARS)
const isExchange = (value: unknown): value is Exchange => {
  const one = value as Exchange | null
  return typeof one === 'object' && one !== null && ['at', 'friend', 'name', 'direction', 'question', 'state'].every(field => typeof one[field as keyof Exchange] === 'string')
}
const lines = async (paths: VaultPaths): Promise<string[]> => (await readFile(logPath(paths), 'utf8').catch(() => '')).split('\n').filter(Boolean)
const parsed = (line: string): Exchange | undefined => { try { const value = JSON.parse(line) as unknown; return isExchange(value) ? value : undefined } catch { return undefined } }

export function appendExchange(paths: VaultPaths, line: Exchange): Promise<void> {
  const kept: Exchange = { ...line, question: cut(line.question), ...line.answer === undefined ? {} : { answer: cut(line.answer) } }
  return queued(paths, async () => { if (!line.key || !(await lines(paths)).some(one => parsed(one)?.key === line.key)) await appendFile(logPath(paths), `${JSON.stringify(kept)}\n`) })
}

export async function readExchanges(paths: VaultPaths, friend?: string): Promise<Exchange[]> {
  return (await lines(paths)).map(parsed).filter((one): one is Exchange => !!one && (!friend || one.friend === friend)).slice(-LOG_LIST)
}

export function dropExchanges(paths: VaultPaths, friend?: string): Promise<number> {
  return queued(paths, async () => {
    const all = await lines(paths)
    const kept = all.filter(line => friend !== undefined && parsed(line)?.friend !== friend)
    if (kept.length !== all.length) await writeFile(logPath(paths), kept.map(line => `${line}\n`).join(''))
    return all.length - kept.length
  })
}

export const REFUSED_WORDS: Record<string, string> = {
  declined: 'Their owner chose not to share that.', not_shared: 'They do not share their work status with you.', blocked: 'They no longer take questions from you.',
  removed: 'You are no longer their friend.', rate: 'They got too many questions; ask again later.', too_long: 'The question was too long for them.',
  no_answer: 'They gave no answer this time.', not_text: 'They take only text and small files.', file_refused: 'They could not take the attached files.',
  hidden: 'That bot does not talk with you.',
  not_delivered: 'Their bot could not be reached for a week, so the question was not delivered; it can be sent again on request.',
}

export type OutboxState = 'queued' | 'sent' | 'answered' | 'refused' | 'undelivered'
export interface OutboxEntry { id: string; friend: string; text: string; files?: string[]; bot?: string; from: 'person' | 'bot'; thread: string; job?: string; part?: string; at: string; state: OutboxState; answer?: string; reason?: string }
export const OUTBOX_OPEN = 50, OUTBOX_MS = 7 * 86_400_000

const outboxPath = (paths: VaultPaths) => join(paths.cache, 'friend-outbox.json')
const isEntry = (value: unknown): value is OutboxEntry => {
  const one = value as OutboxEntry | null
  return typeof one === 'object' && one !== null && ['id', 'friend', 'text', 'thread', 'at'].every(field => typeof one[field as keyof OutboxEntry] === 'string') && ['person', 'bot'].includes(one.from) && ['queued', 'sent', 'answered', 'refused', 'undelivered'].includes(one.state)
}
export const isOpen = (entry: OutboxEntry): boolean => entry.state === 'queued' || entry.state === 'sent'

export async function readOutbox(paths: VaultPaths): Promise<OutboxEntry[]> {
  return (await readRecordFile(outboxPath(paths), 'entries')).records.filter(isEntry)
}

export function changeOutbox<T>(paths: VaultPaths, work: (entries: OutboxEntry[], all: unknown[]) => T): Promise<T> {
  return changeRecordFile(outboxPath(paths), 'entries', stored => work(stored.records.filter(isEntry), stored.records))
}

export function queueOutbox(paths: VaultPaths, entry: Omit<OutboxEntry, 'at' | 'state'>, now: Date): Promise<OutboxEntry | { refused: string }> {
  return changeOutbox(paths, (entries, all) => {
    if (entries.filter(one => one.friend === entry.friend && isOpen(one)).length >= OUTBOX_OPEN) return { refused: `At most ${OUTBOX_OPEN} messages may wait for one friend.` }
    const made: OutboxEntry = { ...entry, at: now.toISOString(), state: 'queued' }
    all.push(made)
    return made
  })
}

export const sendable = (entries: readonly OutboxEntry[], friend: string, again: boolean): OutboxEntry[] => entries.filter(one => one.friend === friend && (one.state === 'queued' || (again && one.state === 'sent'))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

export const askDraft = (entry: OutboxEntry, files: readonly FriendFile[], now: Date): Draft => ({ id: entry.id, to: entry.friend, kind: 'ask', at: Date.parse(entry.at), ttl: Math.max(1, Date.parse(entry.at) + OUTBOX_MS - now.getTime()), body: JSON.stringify({ text: entry.text, ...files.length ? { files: files.map(file => ({ name: file.name, raw: file.bytes.toString('base64') })) } : {}, ...entry.bot ? { bot: entry.bot } : {} }) })

export function readAsk(body: string): { text: string; files: FriendFile[]; bot?: string } | undefined {
  try {
    const { text, files = [], bot } = JSON.parse(body) as { text?: unknown; files?: { name?: unknown; raw?: unknown }[]; bot?: unknown }
    if (typeof text !== 'string' || !Array.isArray(files) || !files.every(file => typeof file?.name === 'string' && typeof file.raw === 'string') || (bot !== undefined && typeof bot !== 'string')) return undefined
    return { text, files: files.map(file => ({ name: file.name as string, bytes: Buffer.from(file.raw as string, 'base64') })), ...bot ? { bot } : {} }
  } catch { return undefined }
}

export function readOutcome(body: string): Outcome | 'waiting' | undefined {
  try {
    const said = JSON.parse(body) as { answer?: unknown; refused?: unknown; state?: unknown }
    return said.state === 'waiting' ? 'waiting' : typeof said.answer === 'string' ? { answer: said.answer } : typeof said.refused === 'string' ? { refused: said.refused as Refusal } : undefined
  } catch { return undefined }
}

export const ackDraft = (answer: Pick<Envelope, 'from' | 're'>, now: Date): Draft => ({ id: `k:${answer.re}`, to: answer.from, kind: 'ack', re: answer.re!, at: now.getTime(), ttl: OUTBOX_MS, body: '' })

export function settleOutbox(paths: VaultPaths, id: string, change: Partial<Pick<OutboxEntry, 'state' | 'answer' | 'reason'>>): Promise<OutboxEntry | undefined> {
  return changeOutbox(paths, entries => {
    const entry = entries.find(one => one.id === id)
    if (!entry || !isOpen(entry)) return undefined
    Object.assign(entry, change)
    return { ...entry }
  })
}

export async function expireOutbox(paths: VaultPaths, now: Date, record: (entry: OutboxEntry) => Promise<void>): Promise<OutboxEntry[]> {
  const ended = (await readOutbox(paths)).filter(one => isOpen(one) && Date.parse(one.at) + OUTBOX_MS <= now.getTime()).map(one => ({ ...one, state: 'undelivered' as const }))
  for (const one of ended) await record(one)
  if (ended.length) await changeOutbox(paths, entries => { for (const one of entries) if (isOpen(one) && ended.some(gone => gone.id === one.id)) one.state = 'undelivered' })
  return ended
}

export const resendable = (one: OutboxEntry, friend: string): boolean => one.friend === friend && one.state === 'undelivered'
export function resendOutbox(paths: VaultPaths, friend: string, now: Date): Promise<number> {
  return changeOutbox(paths, entries => {
    const again = entries.filter(one => resendable(one, friend))
    for (const one of again) { one.state = 'queued'; one.at = now.toISOString() }
    return again.length
  })
}

export async function dropOutbox(paths: VaultPaths, drop: (entry: OutboxEntry) => boolean): Promise<void> {
  if (!(await readOutbox(paths)).some(one => isOpen(one) && drop(one))) return
  await changeOutbox(paths, (_entries, all) => {
    for (let at = all.length - 1; at >= 0; at--) if (isEntry(all[at]) && isOpen(all[at] as OutboxEntry) && drop(all[at] as OutboxEntry)) all.splice(at, 1)
  })
}
