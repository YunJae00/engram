import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { keptTurn, loadBots, replaceBotTurn, type BotTurn } from './bots.js'
import { jobPart, listTasks, memberOpen, partOpen, rootLeft, TEAM_MAX_DEPTH, TEAM_MAX_HIRES, type DelegatedTask, type PeerFate } from './delegated-tasks.js'
import { countsToCap, LINK_PER_DAY, LINK_PER_HOUR, readLinks, type LinkExchange } from './staff-link-policy.js'
import { readFileInTurn, writeJsonFile } from './json-file.js'
import type { VaultPaths } from './vault.js'
import { requestEnd, type PartCause } from './job-ledger.js'

export type InboxKind = 'user' | 'bot_reply' | 'bot' | 'scheduled'
export const INBOX_PRIORITY: Record<InboxKind, 0 | 1 | 2 | 3> = { user: 0, bot_reply: 1, bot: 2, scheduled: 3 }
const TIE_BREAK = ['createdAt', 'id'] as const
type InboxState = 'queued' | 'claimed' | 'waiting' | 'done' | 'failed' | 'dropped'
export const INBOX_MAX_ATTEMPTS = 2
export const INBOX_OPEN_MAX = 50
export const INBOX_KEEP_CLOSED_DAYS = 7
export const HOLD_DEFER_MS = 2_000
const KINDS: readonly InboxKind[] = ['user', 'bot_reply', 'bot', 'scheduled']
const STATES: readonly InboxState[] = ['queued', 'claimed', 'waiting', 'done', 'failed', 'dropped']
const OPEN: readonly InboxState[] = ['queued', 'claimed', 'waiting']
const INBOX_DIR = 'bot-inbox'
const REPORT = 'report:'
const ENDED = { done: 'done', failed: 'failed', stopped: 'stopped' } as const
const KEPT: Record<InboxKind, boolean> = { user: false, bot_reply: false, bot: true, scheduled: true }

export interface PeerThread { root: string; job: string; part: string; hop: number; path: string[]; due?: string; attempt?: number }
export type PeerRefusal = 'self' | 'loop' | 'on-the-job' | 'hop' | 'open-limit' | 'pair-limit' | 'daily-limit' | 'budget' | 'target-gone' | 'inbox-full'
export interface ChatRequestShape { attachments?: string[]; scheduled?: boolean; context?: string; re?: string }

export interface InboxItem {
  id: string
  botId: string
  kind: InboxKind
  state: InboxState
  text: string
  createdAt: string
  claimedAt?: string
  closedAt?: string
  attempts: number
  room?: string
  turn?: string
  from?: { id: string; name: string }
  thread?: PeerThread
  replyExpected?: boolean
  replyTo?: { botId: string; job: string; part: string; attempt?: number }
  reply?: { state: 'done' | 'partial' | 'nothing' | 'failed' | 'stopped' | 'refused'; reason?: PeerRefusal; cause?: PartCause; line?: string }
  request?: ChatRequestShape
  taskId?: string
  after?: { botId: string; id: string }
  passed?: true
  unaddressed?: true
}

export type EnqueueResult = { ok: true; item: InboxItem; position: number; existing?: true } | { ok: false; reason: PeerRefusal }
export interface PeerFacts { items: readonly InboxItem[]; log: readonly LinkExchange[]; tasks: readonly DelegatedTask[]; bots: readonly string[]; perHour?: number; note?: boolean; split?: boolean }
export interface InboxRecords { turns: readonly BotTurn[]; tasks: readonly DelegatedTask[]; lostFiles: ReadonlySet<string>; owed(task: DelegatedTask): boolean }
export interface UnresolvedMessage { id: string; botId: string; at: string; reason: 'text' | 'file' }

export const inboxFile = (paths: VaultPaths, botId: string): string => join(paths.cache, INBOX_DIR, `${botId}.json`)
export const inboxTurnKey = (id: string): string => `inbox:${id}`
export const owedItemId = (task: string): string => `${REPORT}${task}`
export const owedTask = (item: Pick<InboxItem, 'id' | 'kind'>): string | undefined => item.kind === 'bot_reply' && item.id.startsWith(REPORT) ? item.id.slice(REPORT.length) : undefined
const isOpen = (item: InboxItem): boolean => OPEN.includes(item.state)
export const replyItemId = (job: string, part: string, attempt = 0): string => `reply:${job}:${part}${attempt ? `:${attempt}` : ''}`
export const peerRestart = (item: Pick<InboxItem, 'state'> | undefined): PeerFate => !item ? 'end' : OPEN.includes(item.state) ? 'wait' : item.state === 'done' ? 'land' : 'end'
const HOUR_MS = 3_600_000

export function peerRefusal(thread: PeerThread, to: string, facts: PeerFacts, now = new Date()): PeerRefusal | undefined {
  const from = thread.path.at(-1), at = now.getTime(), job = facts.tasks.find(task => task.id === thread.job)
  if (job && job.state in ENDED) return 'target-gone'
  if (to === from) return 'self'
  if (thread.path.includes(to)) return 'loop'
  if (thread.job !== thread.root && facts.tasks.find(task => task.id === thread.root)?.team?.members.some(m => m.botId === to && !m.friend && jobPart(m))) return 'on-the-job'
  if (thread.hop > TEAM_MAX_DEPTH) return 'hop'
  const others = (facts.tasks.find(task => task.id === thread.root)?.team?.members ?? []).filter(m => !m.peer && memberOpen(m)).length
  if (!facts.note && openForRoot(facts.items, thread.root).filter(item => item.kind === 'bot').length + others >= TEAM_MAX_HIRES) return 'open-limit'
  const delivered = facts.split ? [] : facts.log.filter(one => countsToCap(one) && Date.parse(one.at) <= at)
  if (delivered.filter(one => one.from === from && one.to === to && Date.parse(one.at) > at - HOUR_MS).length >= (facts.perHour ?? LINK_PER_HOUR)) return 'pair-limit'
  if (delivered.filter(one => Date.parse(one.at) >= new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()).length >= LINK_PER_DAY) return 'daily-limit'
  if (rootLeft(facts.tasks, thread.root) <= 0) return 'budget'
  if (!facts.bots.includes(to)) return 'target-gone'
  if (facts.items.filter(item => item.botId === to && isOpen(item)).length >= INBOX_OPEN_MAX) return 'inbox-full'
  return undefined
}
const keptDir = (paths: VaultPaths, botId: string): string => join(paths.cache, INBOX_DIR, `${botId}.kept`)
const keptFile = (paths: VaultPaths, item: Pick<InboxItem, 'botId' | 'id'>): string => join(keptDir(paths, item.botId), `${createHash('sha256').update(item.id).digest('hex')}.json`)
const close = async (paths: VaultPaths, item: InboxItem, to: InboxState, now: Date): Promise<void> => {
  await rm(keptFile(paths, item), { force: true })
  Object.assign(item, { state: to, closedAt: now.toISOString() })
}

const readableItem = (value: unknown): value is InboxItem => {
  const one = value as Partial<InboxItem> | null
  return typeof one?.id === 'string' && typeof one.botId === 'string' && KINDS.includes(one.kind!) && STATES.includes(one.state!) && typeof one.text === 'string' && typeof one.createdAt === 'string' && Number.isInteger(one.attempts) && one.attempts! >= 0
}

interface InboxFile { items: InboxItem[]; unreadable: unknown[] }

async function readInbox(paths: VaultPaths, botId: string): Promise<InboxFile> {
  let bytes: Buffer
  try { bytes = await readFileInTurn(inboxFile(paths, botId)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { items: [], unreadable: [] }
    throw error
  }
  let raw: { items?: unknown; unreadable?: unknown } | null
  try { raw = JSON.parse(bytes.toString('utf8')) as typeof raw } catch { raw = null }
  if (!raw || !Array.isArray(raw.items)) throw new Error(`The inbox of ${botId} could not be read; the file was kept as it is.`)
  const items: InboxItem[] = [], unreadable = Array.isArray(raw.unreadable) ? [...raw.unreadable] : []
  for (const one of raw.items as unknown[]) if (readableItem(one)) items.push(one); else unreadable.push(one)
  return { items, unreadable }
}

async function writeInbox(paths: VaultPaths, botId: string, { items, unreadable }: InboxFile, now: Date): Promise<void> {
  const oldest = new Date(now.getTime() - INBOX_KEEP_CLOSED_DAYS * 86_400_000).toISOString()
  await writeJsonFile(inboxFile(paths, botId), { items: items.filter(item => isOpen(item) || (item.closedAt ?? item.createdAt) >= oldest), ...(unreadable.length ? { unreadable } : {}) }, { space: 2 })
}

const chains = new Map<string, Promise<unknown>>()
function inTurn<T>(paths: VaultPaths, botId: string, work: () => Promise<T>): Promise<T> {
  const key = inboxFile(paths, botId)
  const next = (chains.get(key) ?? Promise.resolve()).then(work)
  const tail = next.catch(() => undefined)
  chains.set(key, tail)
  void tail.then(() => { if (chains.get(key) === tail) chains.delete(key) })
  return next
}

function changeInbox<T>(paths: VaultPaths, botId: string, work: (items: InboxItem[]) => T | Promise<T>, now = new Date()): Promise<T> {
  return inTurn(paths, botId, async () => {
    const stored = await readInbox(paths, botId)
    const before = JSON.stringify(stored.items)
    const out = await work(stored.items)
    if (JSON.stringify(stored.items) !== before) await writeInbox(paths, botId, stored, now)
    return out
  })
}

export async function inboxBots(paths: VaultPaths): Promise<string[]> {
  const names = await readdir(join(paths.cache, INBOX_DIR)).catch(() => [] as string[])
  return names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length))
}

async function holders(paths: VaultPaths, ref: { botId: string; id: string }): Promise<string[]> {
  const held: string[] = []
  for (const botId of await inboxBots(paths)) {
    const items = await readInbox(paths, botId).then(file => file.items, () => [])
    if (items.some(item => item.state === 'queued' && item.after?.botId === ref.botId && item.after.id === ref.id)) held.push(botId)
  }
  return held
}

export function enqueue(paths: VaultPaths, item: Omit<InboxItem, 'id' | 'state' | 'createdAt' | 'attempts'> & { id?: string }, now = new Date(), caps: Pick<PeerFacts, 'perHour' | 'split'> = {}): Promise<EnqueueResult> {
  return changeInbox(paths, item.botId, async (items): Promise<EnqueueResult> => {
    const waiting = (): number => items.filter(one => one.state === 'queued' || one.state === 'claimed').length
    const kept = item.id === undefined ? -1 : items.findIndex(one => one.id === item.id)
    if (kept >= 0 && (isOpen(items[kept]!) || item.kind === 'bot' || item.replyTo)) return { ok: true, item: items[kept]!, position: waiting(), existing: true }
    const note = item.replyExpected === false
    if (item.kind === 'bot') {
      if (!item.thread) throw new Error('A request between bots needs its thread.')
      const rest = (await Promise.all((await inboxBots(paths)).filter(one => one !== item.botId).map(one => readInbox(paths, one).then(file => file.items, () => [])))).flat()
      const refused = peerRefusal(item.thread, item.botId, { items: [...items, ...rest], log: (await readLinks(paths)).log, tasks: await listTasks(paths), bots: (await loadBots(paths)).filter(bot => !bot.hidden).map(bot => bot.id), note, ...caps }, now)
      if (refused) return { ok: false, reason: refused }
    } else if (item.kind === 'scheduled' && items.filter(isOpen).length >= INBOX_OPEN_MAX) return { ok: false, reason: 'inbox-full' }
    const at = now.toISOString()
    const added: InboxItem = { ...item, id: item.id ?? `i-${now.getTime().toString(36)}-${String(items.filter(one => one.createdAt === at).length).padStart(4, '0')}-${createHash('sha256').update(`${item.botId}\n${at}\n${items.length}\n${item.text}`).digest('hex').slice(0, 6)}`, state: note ? 'done' : 'queued', createdAt: at, attempts: 0, ...(note ? { closedAt: at } : {}) }
    if ((KEPT[added.kind] || added.room) && !note) await writeJsonFile(keptFile(paths, added), added)
    if (kept >= 0) items.splice(kept, 1)
    items.push(added)
    return { ok: true, item: added, position: waiting() }
  }, now)
}

export function nextItem(items: readonly InboxItem[], other: (ref: { botId: string; id: string }) => InboxItem | undefined): InboxItem | undefined {
  const head = items.filter(item => item.state === 'queued').sort((a, b) => INBOX_PRIORITY[a.kind] - INBOX_PRIORITY[b.kind] || TIE_BREAK.reduce((order, key) => order || (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0), 0))[0]
  const before = head?.after && other(head.after)
  return before && isOpen(before) && !before.passed ? undefined : head
}

export async function claimNext(paths: VaultPaths, botId: string, now = new Date()): Promise<InboxItem | undefined> {
  const others = new Map<string, InboxItem[]>()
  return changeInbox(paths, botId, async items => {
    if (items.some(item => item.state === 'claimed')) return undefined
    for (const ref of items.flatMap(item => item.state === 'queued' && item.after && item.after.botId !== botId ? [item.after] : [])) if (!others.has(ref.botId)) others.set(ref.botId, (await readInbox(paths, ref.botId)).items)
    const next = nextItem(items, ref => (ref.botId === botId ? items : others.get(ref.botId) ?? []).find(one => one.id === ref.id))
    if (!next) return undefined
    next.state = 'claimed'
    next.attempts++
    next.claimedAt = now.toISOString()
    return { ...next }
  }, now)
}

export function wordsToRead(paths: VaultPaths, botId: string, aside: { turn: string | undefined } | undefined): Promise<InboxItem[]> {
  return changeInbox(paths, botId, async items => {
    const words = items.filter(item => item.kind === 'user' && item.state === 'queued' && !item.room && !item.taskId && !item.attempts && !item.request?.attachments?.length)
    if (aside) for (const { id } of words) {
      const kept = await keptTurn(paths, botId, inboxTurnKey(id))
      if (kept && !kept.aside) await replaceBotTurn(paths, botId, inboxTurnKey(id), { ...kept, aside: true, ...(aside.turn ? { turn: aside.turn } : {}) })
    }
    return words.map(item => ({ ...item }))
  })
}

export function park(paths: VaultPaths, botId: string, id: string, taskId: string): Promise<void> {
  return changeInbox(paths, botId, items => {
    const item = items.find(one => one.id === id)
    if (item?.state !== 'claimed') return
    item.state = 'waiting'
    item.attempts = 0
    item.taskId = taskId
  })
}

export function resumeItem(paths: VaultPaths, botId: string, id: string): Promise<void> {
  return changeInbox(paths, botId, items => {
    const item = items.find(one => one.id === id)
    if (item?.state === 'waiting') item.state = 'queued'
  })
}

export async function pass(paths: VaultPaths, botId: string, id: string): Promise<string[]> {
  const passed = await changeInbox(paths, botId, items => {
    const item = items.find(one => one.id === id)
    if (item?.state !== 'queued' || item.passed) return false
    item.passed = true
    return true
  })
  return passed ? holders(paths, { botId, id }) : []
}

export async function finish(paths: VaultPaths, botId: string, id: string, state: 'done' | 'failed' | 'dropped', taskId?: string, now = new Date()): Promise<string[]> {
  const closed = await changeInbox(paths, botId, async items => {
    const item = items.find(one => one.id === id)
    if (!item || !isOpen(item)) return false
    const stored = item.kind === 'user' ? await keptTurn(paths, item.room ?? botId, inboxTurnKey(id)) : undefined
    if (stored) { const rest = { ...stored }; delete rest.inbox; await replaceBotTurn(paths, item.room ?? botId, inboxTurnKey(id), rest) }
    await close(paths, item, state, now)
    if (taskId) item.taskId = taskId
    return true
  }, now)
  return closed ? holders(paths, { botId, id }) : []
}

export async function requeueClaimed(paths: VaultPaths, now = new Date()): Promise<InboxItem[]> {
  const moved: InboxItem[] = []
  for (const botId of await inboxBots(paths)) {
    await changeInbox(paths, botId, async items => {
      for (const item of items) if (item.state === 'claimed') {
        if (item.attempts >= INBOX_MAX_ATTEMPTS) await close(paths, item, 'failed', now); else item.state = 'queued'
        moved.push({ ...item })
      }
    }, now).catch(() => undefined)
  }
  return moved
}

export async function openItems(paths: VaultPaths, botId?: string): Promise<InboxItem[]> {
  const found: InboxItem[] = []
  for (const one of botId === undefined ? await inboxBots(paths) : [botId]) found.push(...await inTurn(paths, one, () => readInbox(paths, one)).then(file => file.items.filter(isOpen), () => []))
  return found
}

export const retext = (paths: VaultPaths, botId: string, id: string, text: string): Promise<void> => changeInbox(paths, botId, items => { const item = items.find(one => one.id === id && isOpen(one)); if (item) item.text = text })

export async function dropRequests(paths: VaultPaths, jobs: readonly string[], now = new Date(), parts?: readonly string[]): Promise<{ dropped: InboxItem[]; running: InboxItem[] }> {
  const dropped: InboxItem[] = [], running: InboxItem[] = []
  for (const botId of new Set([...await inboxBots(paths), ...(await loadBots(paths)).map(bot => bot.id)])) {
    await changeInbox(paths, botId, async items => {
      for (const item of items) if (item.kind === 'bot' && isOpen(item) && item.thread && jobs.includes(item.thread.job) && (!parts || parts.includes(item.thread.part))) {
        if (item.state === 'claimed') { running.push({ ...item }); continue }
        await close(paths, item, 'dropped', now)
        dropped.push({ ...item })
      }
    }, now).catch(() => undefined)
  }
  return { dropped, running }
}

export const PEER_HISTORY_TURNS = 12
export const PEER_HISTORY_CHARS = 6_000
export function peerHistory<T extends Pick<BotTurn, 'role' | 'text' | 'progress' | 'error' | 'sent' | 'card' | 'by' | 'inbox'>>(turns: readonly T[]): T[] {
  const kept = turns.filter(turn => !turn.progress && !turn.error && !turn.sent && !turn.card && !turn.inbox && !(turn.role === 'user' && turn.by)).slice(-PEER_HISTORY_TURNS)
  let size = kept.reduce((sum, turn) => sum + turn.text.length, 0)
  while (kept.length > 1 && size > PEER_HISTORY_CHARS) size -= kept.shift()!.text.length
  return kept
}

export const GROUP_HISTORY_TURNS = 40
export function groupHistory<T extends Pick<BotTurn, 'progress' | 'error' | 'sent' | 'inbox' | 'event'>>(turns: readonly T[]): T[] {
  return turns.filter(turn => !turn.progress && !turn.error && !turn.sent && !turn.inbox && !turn.event).slice(-GROUP_HISTORY_TURNS)
}

export const inboxItem = (paths: VaultPaths, botId: string, id: string): Promise<InboxItem | undefined> => inTurn(paths, botId, () => readInbox(paths, botId)).then(file => file.items.find(item => item.id === id), () => undefined)

export const openForRoot = (items: readonly InboxItem[], root: string): InboxItem[] => items.filter(item => isOpen(item) && item.thread?.root === root)

function salvage(text: string): InboxItem[] {
  const found: InboxItem[] = []
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    let depth = 0, quoted = false
    for (let at = start; at < text.length; at++) {
      const char = text[at]
      if (quoted) { if (char === '\\') at++; else if (char === '"') quoted = false; continue }
      if (char === '"') quoted = true
      else if (char === '{') depth++
      else if (char === '}' && --depth === 0) {
        let value: unknown
        try { value = JSON.parse(text.slice(start, at + 1)) } catch { break }
        if (readableItem(value)) { found.push(value); start = at }
        break
      }
    }
  }
  return found
}

export function recoverInbox(paths: VaultPaths, botId: string, read: () => Promise<InboxRecords>, now = new Date()): Promise<{ recovered: InboxItem[]; unresolved: UnresolvedMessage[]; quarantined: string }> {
  return inTurn(paths, botId, async () => {
    const whole = await readInbox(paths, botId).catch(() => undefined)
    if (whole) return { recovered: [], unresolved: [], quarantined: '' }
    const records = await read()
    const file = inboxFile(paths, botId), bytes = await readFile(file)
    const quarantined = `${file}.corrupt-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}`
    if (!(await readFile(quarantined).catch(() => undefined))?.equals(bytes)) { await mkdir(join(paths.cache, INBOX_DIR), { recursive: true }); await writeFile(quarantined, bytes) }
    const items = salvage(bytes.toString('utf8')).filter(item => item.botId === botId)
    const had = new Set(items.map(item => item.id)), recovered: InboxItem[] = [], unresolved: UnresolvedMessage[] = []
    const rebuilt = (item: InboxItem): void => { if (!had.has(item.id)) { had.add(item.id); items.push(item); recovered.push(item) } }
    for (const turn of records.turns) {
      if (turn.role !== 'user' || !turn.inbox || had.has(turn.inbox)) continue
      const task = records.tasks.find(one => one.inbox === turn.inbox)
      const ended = !!task && task.state in ENDED
      const lost = !turn.text.trim() && !turn.attachments?.length ? 'text' as const : turn.attachments?.some(one => records.lostFiles.has(one)) ? 'file' as const : undefined
      if (lost && !ended) { unresolved.push({ id: turn.inbox, botId, at: turn.at, reason: lost }); continue }
      rebuilt({ id: turn.inbox, botId, kind: 'user', state: ended ? 'done' : 'queued', text: turn.text, createdAt: turn.at, attempts: 0, ...(ended ? { closedAt: now.toISOString() } : {}), ...(turn.attachments?.length || turn.re ? { request: { ...(turn.attachments?.length ? { attachments: turn.attachments } : {}), ...(turn.re ? { re: turn.re } : {}) } } : {}), ...(turn.turn ? { turn: turn.turn } : {}), ...(task ? { taskId: task.id } : {}) })
    }
    for (const task of records.tasks) if (task.botId === botId && records.owed(task)) rebuilt({ id: owedItemId(task.id), botId, kind: 'bot_reply', state: 'queued', text: '', createdAt: now.toISOString(), attempts: 0 })
    for (const task of records.tasks) {
      const to = task.from, reply = requestEnd(task)
      if (to?.botId === botId && reply && partOpen(records.tasks.find(one => one.id === to.job), to.part)) rebuilt({ id: replyItemId(to.job, to.part, to.attempt), botId, kind: 'bot_reply', state: 'queued', text: '', createdAt: task.finishedAt ?? task.updatedAt, attempts: 0, replyTo: { botId, job: to.job, part: to.part, ...(to.attempt ? { attempt: to.attempt } : {}) }, reply })
    }
    const keptItems = (await Promise.all((await readdir(keptDir(paths, botId)).catch(() => [] as string[])).map(name => readFile(join(keptDir(paths, botId), name), 'utf8').then(JSON.parse as (text: string) => unknown, () => undefined)))).filter(readableItem).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    for (const kept of keptItems) {
      if (kept.botId !== botId || had.has(kept.id)) continue
      const task = records.tasks.find(one => one.id === kept.taskId || one.inbox === kept.id && one.createdAt >= kept.createdAt)
      if (task && task.state in ENDED) await rm(keptFile(paths, kept), { force: true })
      else rebuilt({ ...kept, state: 'queued', attempts: 0, ...(task ? { taskId: task.id } : {}) })
    }
    await writeInbox(paths, botId, { items, unreadable: [] }, now)
    return { recovered, unresolved, quarantined }
  })
}
