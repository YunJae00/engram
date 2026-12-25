import { writeJsonFile } from './json-file.js'
import { appendFileSync } from 'node:fs'
import { appendFile, constants, copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { VaultPaths } from './vault.js'
import type { FileCard } from './agent-loop.js'
import { forgetBotMemory } from './bot-memory.js'
import { isSchedule, keptAt, type Schedule } from './schedule.js'
import { renameWithRetry } from './rename-with-retry.js'
import { parseAsk } from './ask.js'
import { withoutReplies } from './agent-history.js'
import { withAttached } from './attached-names.js'
import { BOT_NAME_CHARS, botNameKey, botPatchError, cleanName } from './bot-fields.js'
import { isUntitledBotName, UNTITLED_BOT_NAME } from './untitled-bot.js'
import { assignCharacter, isCharacterId, newBotId, type CharacterId } from './bot-character.js'

export interface BotTask {
  id: string
  name: string
  goal: string
  lastRunAt?: string
  since?: string
  schedule?: Schedule
  routineId?: string
  watch?: TaskWatch
  seen?: string[]
  chat?: string
  paused?: true
}

export interface TaskWatch { tool: string; args: Record<string, unknown> }

export interface Bot {
  id: string
  name: string
  purpose: string
  createdAt: string
  webSites?: { origin: string; visits: number }[]
  tasks?: BotTask[]
  declined?: string[]
  avatar?: BotAvatar
  label?: string
  madeFor?: { job: string; covers: string }
  formerNames?: string[]
  primary?: true
  hidden?: true
  notify?: 'all' | 'attention' | 'off'
  skills?: string[]
  templateId?: string
  updatedAt?: string
}

export type BotAvatar = { body: number; face: number; accessory: number; palette: number } | { image: string } | { tint: number } | { character: CharacterId }
export type BotPatch = Partial<Pick<Bot, 'name' | 'purpose' | 'avatar' | 'label' | 'hidden' | 'notify' | 'skills' | 'templateId'>> & { primary?: boolean }

export interface TurnEvidence {
  checks: { requirement: string; status: 'pass' | 'fail' | 'unknown' | 'not_applicable'; basis: string }[]
  grounding: { status: 'pass' | 'fail' | 'unknown'; basis: string }
  sources: string[]
  record?: { confirmed: number; checked: number }
}

export type SentState = 'queued' | 'running' | 'done' | 'partial' | 'failed' | 'waiting' | 'stopped'

export interface SentMark {
  job: string
  parts: string[]
  to?: { id: string; name: string }
  helpers?: number
  state: SentState
}

export type CardFate = 'approved' | 'declined' | 'expired' | 'closed'

export interface CardMark {
  task: string
  id: string
  words: string
  url: string
  host: string
  fate?: CardFate
}

const HEARD_STATES = ['answering', 'waiting', 'answered', 'declined', 'unanswered'] as const
export type HeardState = typeof HEARD_STATES[number]

export interface HeardMark {
  from: string
  question: string
  state: HeardState
  answer?: string
  reason?: string
  files?: string[]
}

export type RoomEvent = { kind: 'joined' | 'left'; who: { id: string; name: string } } | { kind: 'renamed'; name: string }

export interface BotTurn {
  id?: string
  role: 'user' | 'assistant'
  text: string
  progress?: boolean
  work?: string[]
  at: string
  attachments?: string[]
  typed?: true
  evidence?: TurnEvidence
  scheduled?: boolean
  aside?: boolean
  error?: boolean
  errorKind?: string
  provider?: string
  asked?: string
  files?: FileCard[]
  by?: { id: string; name: string }
  mentions?: string[]
  re?: string
  options?: string[]
  turn?: string
  key?: string
  sent?: SentMark
  job?: string
  part?: string
  inbox?: string
  unresolved?: boolean
  event?: RoomEvent
  card?: CardMark
  heard?: HeardMark
}

interface BotSuggestion {
  name: string
  purpose: string
  reason: string
}

const BOTS_FILE = 'bots.json'
const CHAT_DIR = 'bot-chats'
const TRANSCRIPT_CAP = 400

function botsPath(paths: VaultPaths): string {
  return join(paths.cache, BOTS_FILE)
}

function chatPath(paths: VaultPaths, botId: string): string {
  return join(paths.cache, CHAT_DIR, `${botId}.jsonl`)
}

interface BotsFile {
  bots: Bot[]
  dismissed: string[]
}

interface StoredBots { raw: Record<string, unknown>; bots: unknown[]; dismissed: unknown[] }

function isBot(entry: unknown): entry is Bot {
  return typeof (entry as Bot | null)?.id === 'string' && typeof (entry as Bot).name === 'string'
}

async function readBotsBytes(paths: VaultPaths): Promise<Buffer | undefined> {
  try { return await readFile(botsPath(paths)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function parseBots(bytes: Buffer | undefined): StoredBots | undefined {
  if (!bytes) return { raw: {}, bots: [], dismissed: [] }
  let raw: unknown
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) } catch { return undefined }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { bots, dismissed = [] } = raw as { bots?: unknown; dismissed?: unknown }
  return Array.isArray(bots) && Array.isArray(dismissed) ? { raw: raw as Record<string, unknown>, bots, dismissed } : undefined
}

async function readBotsFile(paths: VaultPaths): Promise<BotsFile> {
  const stored = parseBots(await readBotsBytes(paths).catch(() => Buffer.alloc(0)))
  return { bots: stored?.bots.filter(isBot) ?? [], dismissed: stored?.dismissed.filter((n): n is string => typeof n === 'string') ?? [] }
}

async function readForWrite(paths: VaultPaths): Promise<StoredBots> {
  const bytes = await readBotsBytes(paths)
  const stored = parseBots(bytes)
  if (stored) return stored
  const target = botsPath(paths)
  const copy = `${target}.corrupt-${createHash('sha256').update(bytes!).digest('hex').slice(0, 16)}`
  if (!(await readFile(copy).catch(() => undefined))?.equals(bytes!)) {
    const scratch = `${target}.${process.pid}.copy.tmp`
    await writeFile(scratch, bytes!)
    await renameWithRetry(scratch, copy)
  }
  throw new Error(`bots.json could not be read and was left as is; a copy is kept at ${copy}`)
}

export const BOTS_COPY = 'bots.pre-step8.json'
export const SEEN_CAP = 2000
const copied = new Set<string>()

async function copyOnce(paths: VaultPaths, target: string): Promise<void> {
  if (copied.has(target)) return
  try { await copyFile(target, join(paths.cache, BOTS_COPY), constants.COPYFILE_EXCL) } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return
    if (code !== 'EEXIST') throw error
  }
  copied.add(target)
}

async function writeBotsFile(paths: VaultPaths, file: Record<string, unknown>): Promise<void> {
  await mkdir(paths.cache, { recursive: true })
  const target = botsPath(paths)
  await copyOnce(paths, target)
  await writeJsonFile(target, file, { space: 2 })
}

const queues = new Map<string, Promise<unknown>>()

function serialized<T>(paths: VaultPaths, work: () => Promise<T>, key = botsPath(paths)): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work)
  const settled = next.then(() => undefined, () => undefined)
  queues.set(key, settled)
  void settled.then(() => { if (queues.get(key) === settled) queues.delete(key) })
  return next
}

export async function loadBots(paths: VaultPaths): Promise<Bot[]> {
  return (await readBotsFile(paths)).bots
}

export async function loadBotsStrict(paths: VaultPaths): Promise<Bot[]> {
  const stored = parseBots(await readBotsBytes(paths))
  if (!stored) throw new Error('bots.json could not be read')
  return stored.bots.filter(isBot)
}

export function recordBotSites(paths: VaultPaths, botId: string, urls: string[]): Promise<void> {
  const origins = urls.flatMap(value => {
    try { const url = new URL(value); return /^https?:$/.test(url.protocol) && !url.username && !url.password ? [url.origin] : [] } catch { return [] }
  })
  if (!origins.length) return Promise.resolve()
  return mutateBots(paths, bots => {
    const bot = bots.find(one => one.id === botId)
    if (!bot) return
    const counts = new Map((bot.webSites ?? []).map(site => [site.origin, site.visits]))
    for (const origin of origins) counts.set(origin, (counts.get(origin) ?? 0) + 1)
    bot.webSites = [...counts].map(([origin, visits]) => ({ origin, visits })).sort((a, b) => b.visits - a.visits).slice(0, 8)
  })
}

function mutateBots<T>(paths: VaultPaths, work: (bots: Bot[]) => T): Promise<T> {
  return serialized(paths, async () => {
    const stored = await readForWrite(paths)
    const bots = stored.bots.filter(isBot)
    const known = new Set<unknown>(bots)
    const out = work(bots)
    const kept = stored.bots.filter((entry) => !known.has(entry) || bots.includes(entry as Bot))
    await writeBotsFile(paths, { ...stored.raw, bots: [...kept, ...bots.filter((bot) => !known.has(bot))], dismissed: stored.dismissed })
    return out
  })
}

const SUGGESTION_NAME_CAP = 80

function suggestionKey(name: string): string {
  return name.trim().toLowerCase()
}

export async function loadDismissedSuggestions(paths: VaultPaths): Promise<string[]> {
  return (await readBotsFile(paths)).dismissed
}

export function dismissBotSuggestion(paths: VaultPaths, name: string): Promise<void> {
  const key = suggestionKey(name).slice(0, SUGGESTION_NAME_CAP)
  if (!key) return Promise.resolve()
  return serialized(paths, async () => {
    const stored = await readForWrite(paths)
    if (stored.dismissed.includes(key)) return
    await writeBotsFile(paths, { ...stored.raw, bots: stored.bots, dismissed: [...stored.dismissed, key] })
  })
}

export { UNTITLED_BOT_NAME }
const TITLE_CHARS = 40

export function titleFromMessage(message: string): string {
  const line = message.replace(/\s+/g, ' ').trim()
  const first = (/^.*?[.?!。？！](?=\s|$)/u.exec(line)?.[0] ?? line).replace(/[.?!。？！\s]+$/u, '') || line
  const chars = Array.from(first)
  if (chars.length <= TITLE_CHARS) return first || UNTITLED_BOT_NAME
  const cut = chars.slice(0, TITLE_CHARS).join('')
  const space = cut.lastIndexOf(' ')
  return (space > TITLE_CHARS / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:·-]+$/u, '')
}

function freeName(bots: readonly Bot[], name: string, self?: Bot): string {
  const taken = new Set(bots.filter(bot => bot !== self).map(bot => botNameKey(bot.name)))
  if (isUntitledBotName(name) || !taken.has(botNameKey(name))) return name
  for (let n = 2; ; n++) {
    const tail = ` ${n}`, one = `${[...name].slice(0, BOT_NAME_CHARS - tail.length).join('').trim()}${tail}`
    if (!taken.has(botNameKey(one))) return one
  }
}

export async function createBot(
  paths: VaultPaths,
  input: { name: string; purpose?: string; character?: CharacterId },
  now: Date = new Date(),
): Promise<Bot> {
  const name = cleanName(input.name)
  const purpose = (input.purpose ?? '').trim().slice(0, 2000)
  if (!name) throw new Error('a bot needs a name')
  if (input.character !== undefined && !isCharacterId(input.character)) throw new Error('avatar must be one of the 8 orbs')
  const bot: Bot = { id: '', name, purpose, createdAt: now.toISOString(), updatedAt: new Date().toISOString() }
  await mutateBots(paths, (bots) => {
    bot.id = newBotId(new Set(bots.map((b) => b.id)), now)
    bot.name = freeName(bots, name)
    bot.avatar = { character: assignCharacter(bot.id, bots, input.character) }
    bots.push(bot)
    if (!bots.some((b) => b.primary === true)) bot.primary = true
  })
  return bot
}

export async function renameBot(paths: VaultPaths, id: string, name: string): Promise<string | undefined> {
  const next = cleanName(name)
  if (!next) return undefined
  return mutateBots(paths, (bots) => {
    const bot = bots.find((b) => b.id === id)
    if (bot) bot.name = freeName(bots, next, bot)
    return bot?.name
  })
}

export async function deleteBot(paths: VaultPaths, id: string, opts: { undoCreate?: Bot } = {}): Promise<void> {
  await serialized(paths, async () => {
    const stored = await readForWrite(paths), same = stored.bots.filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null && (b as Bot).id === id)
    if (same.length === 0) return
    const [undo, one] = [opts.undoCreate, same[0]], undoing = !!undo && same.length === 1 && one!.createdAt === undo.createdAt && one!.updatedAt === undo.updatedAt && Object.keys(one!).every((k) => ['id', 'name', 'purpose', 'createdAt', 'updatedAt', 'primary', 'avatar'].includes(k))
    if (same.some((b) => b.primary === true) && !undoing) throw new Error('the primary bot cannot be deleted; make another bot primary first')
    await writeBotsFile(paths, { ...stored.raw, bots: stored.bots.filter((b) => !same.includes(b as Record<string, unknown>)), dismissed: stored.dismissed })
  })
  await forgetBotMemory(paths, id)
}

export async function addBotTask(
  paths: VaultPaths,
  botId: string,
  input: { name: string; goal: string; schedule?: Schedule; routineId?: string; watch?: TaskWatch; seen?: string[] },
  now: Date = new Date(),
): Promise<BotTask> {
  const name = input.name.trim().slice(0, 60)
  const goal = input.goal.trim().slice(0, 500)
  if (!name) throw new Error('a task needs a name')
  if (!goal) throw new Error('a task needs a goal — what should it do?')
  if (input.schedule !== undefined && !isSchedule(input.schedule)) throw new Error('a schedule needs days, an hour and a minute')
  const task: BotTask = {
    id: `task-${now.getTime().toString(36)}-${Math.floor(Math.random() * 0xffff).toString(16)}`,
    name,
    goal,
    since: keptAt(now),
    ...(input.schedule ? { schedule: input.schedule } : {}),
    ...(input.routineId ? { routineId: input.routineId } : {}),
    ...(input.watch ? { watch: input.watch } : {}),
    ...(input.seen ? { seen: input.seen } : {}),
  }
  await mutateBots(paths, (bots) => {
    const bot = bots.find((b) => b.id === botId)
    if (!bot) throw new Error('no such bot')
    bot.tasks = [...(bot.tasks ?? []), task]
  })
  return task
}

export async function declineStanding(paths: VaultPaths, botId: string, key: string): Promise<void> {
  if (!key) return
  await mutateBots(paths, (bots) => {
    const bot = bots.find((b) => b.id === botId)
    if (bot) bot.declined = [...new Set([...(bot.declined ?? []), key])].slice(-100)
  })
}

export async function removeBotTask(paths: VaultPaths, botId: string, taskId: string): Promise<void> {
  await mutateBots(paths, (bots) => {
    const bot = bots.find((b) => b.id === botId)
    if (bot) bot.tasks = (bot.tasks ?? []).filter((x) => x.id !== taskId)
  })
}

export async function markBotTask(paths: VaultPaths, botId: string, taskId: string, patch: Partial<Pick<BotTask, 'lastRunAt' | 'since' | 'seen' | 'paused'>>): Promise<void> {
  await mutateBots(paths, (bots) => {
    const task = bots.find((b) => b.id === botId)?.tasks?.find((x) => x.id === taskId)
    if (task) Object.assign(task, patch)
  })
}

export async function loadArchivedBots(paths: VaultPaths): Promise<Bot[]> {
  const kept = parseBots(await readBotsBytes(paths).catch(() => undefined))?.raw['archived']
  return Array.isArray(kept) ? kept.filter(isBot) : []
}

function moveBot(paths: VaultPaths, id: string, from: 'bots' | 'archived'): Promise<Bot> {
  return serialized(paths, async () => {
    const stored = await readForWrite(paths)
    const archived: unknown[] = Array.isArray(stored.raw['archived']) ? stored.raw['archived'] : []
    const source = from === 'bots' ? stored.bots : archived
    const bot = source.filter(isBot).find((b) => b.id === id)
    if (!bot) throw new Error('no such bot')
    if (bot.primary === true) throw new Error('the primary bot cannot be let go')
    const rest = source.filter((entry) => entry !== bot)
    await writeBotsFile(paths, { ...stored.raw, bots: from === 'bots' ? rest : [...stored.bots, bot], archived: from === 'bots' ? [...archived, bot] : rest, dismissed: stored.dismissed })
    return bot
  })
}

export const archiveBot = (paths: VaultPaths, id: string): Promise<Bot> => moveBot(paths, id, 'bots')
export const restoreBot = (paths: VaultPaths, id: string): Promise<Bot> => moveBot(paths, id, 'archived')

export function markMadeFor(paths: VaultPaths, id: string, madeFor?: NonNullable<Bot['madeFor']>): Promise<Bot | undefined> {
  return mutateBots(paths, (bots) => {
    const bot = bots.find((b) => b.id === id)
    if (!bot) return undefined
    if (madeFor) Object.assign(bot, { madeFor, label: madeFor.covers })
    else delete bot.madeFor
    bot.updatedAt = new Date().toISOString()
    return { ...bot }
  })
}

const TRANSCRIPT_COMPACT_BYTES = 2_000_000
const compactAt = new Map<string, number>()

export async function updateBot(paths: VaultPaths, id: string, patch: BotPatch): Promise<Bot> {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) throw new Error('a bot change must be an object')
  const copy: BotPatch = { ...patch }
  if (copy.avatar && typeof copy.avatar === 'object' && !Array.isArray(copy.avatar)) copy.avatar = { ...copy.avatar }
  if (Array.isArray(copy.skills)) copy.skills = [...copy.skills]
  const error = botPatchError(copy)
  if (error) throw new Error(error)
  if (copy.name !== undefined) copy.name = cleanName(copy.name)
  if (copy.purpose !== undefined) copy.purpose = copy.purpose.trim().slice(0, 2000)
  return mutateBots(paths, (bots) => {
    const bot = bots.find((b) => b.id === id)
    if (!bot) throw new Error('no such bot')
    if (bot.primary && Object.hasOwn(copy, 'primary') && copy.primary !== true) throw new Error('the primary bot stays primary until another one is made primary')
    if (copy.primary) for (const other of bots) if (other !== bot) delete other.primary
    const was = bot.name.trim()
    if (copy.name && copy.name !== was && bots.some(other => other !== bot && botNameKey(other.name) === botNameKey(copy.name!))) throw new Error('another bot already has that name')
    if (copy.name && copy.name !== was) bot.formerNames = [...(bot.formerNames ?? []).filter(name => name !== was && name !== copy.name), was].slice(-8)
    const fields = bot as unknown as Record<string, unknown>
    for (const [key, value] of Object.entries(copy)) {
      if (value === undefined || value === false) delete fields[key]
      else fields[key] = value
    }
    bot.updatedAt = new Date().toISOString()
    return { ...bot }
  })
}

const turnListeners = new Set<(botId: string, turn?: BotTurn) => void>()

export const onBotTurn = (listener: (botId: string, turn?: BotTurn) => void): void => { turnListeners.add(listener) }

export const newTurnId = (): string => randomUUID()

const storedLaterAbove = (line: string, turn: BotTurn): boolean => {
  try {
    const row = JSON.parse(line) as BotTurn
    const said = row.role === 'user' ? !row.by : !!row.by && row.by.id !== turn.by?.id
    return said && Date.parse(row.at) > Date.parse(turn.at)
  } catch { return false }
}

export function appendBotTurn(paths: VaultPaths, botId: string, said: BotTurn, allowed: () => boolean = () => true): Promise<boolean> {
  const file = chatPath(paths, botId), turn: BotTurn = { ...said, id: said.id ?? newTurnId(), ...(said.role === 'user' && said.attachments?.length ? { typed: true } : {}) }
  return serialized(paths, async () => {
    if (turn.key && (await storedRows(paths, botId, Infinity)).some(one => one.key === turn.key)) return false
    await mkdir(join(paths.cache, CHAT_DIR), { recursive: true })
    if (!allowed()) return false
    const lines = turn.role === 'assistant' ? (await readFile(file, 'utf8').catch(() => '')).replace(/\n$/, '').split('\n') : []
    let at = lines.length
    while (at > 0 && storedLaterAbove(lines[at - 1]!, turn)) at--
    if (at < lines.length) {
      const scratch = `${file}.${process.pid}.tmp`
      await writeFile(scratch, `${[...lines.slice(0, at), JSON.stringify(turn), ...lines.slice(at)].join('\n')}\n`)
      await renameWithRetry(scratch, file)
    }
    else if (turn.key) appendFileSync(file, `${JSON.stringify(turn)}\n`)
    else await appendFile(file, `${JSON.stringify(turn)}\n`)
    const size = await stat(file).then(s => s.size, () => 0)
    if (size < (compactAt.get(file) ?? TRANSCRIPT_COMPACT_BYTES)) return true
    const all = await storedRows(paths, botId, Infinity)
    const rows = all.filter((row, at) => at >= all.length - TRANSCRIPT_CAP || unanswered(row))
    const data = `${rows.map(row => JSON.stringify(row)).join('\n')}\n`
    const scratch = `${file}.${process.pid}.tmp`
    await writeFile(scratch, data)
    await renameWithRetry(scratch, file)
    if (compactAt.size >= 256) compactAt.delete(compactAt.keys().next().value!)
    compactAt.set(file, Buffer.byteLength(data) + TRANSCRIPT_COMPACT_BYTES)
    return true
  }, file).then(written => { if (written) for (const listener of turnListeners) listener(botId, turn); return written })
}

export function replaceBotTurn(paths: VaultPaths, botId: string, key: string, turn: BotTurn): Promise<boolean> {
  const file = chatPath(paths, botId)
  return serialized(paths, async () => {
    let raw: string
    try { raw = await readFile(file, 'utf8') } catch { return false }
    let found = false
    const next = raw.split('\n').map((line, index) => {
      if (!line.trim()) return line
      try {
        const parsed = JSON.parse(line) as BotTurn
        if (parsed.key !== key) return line
        found = true
        return JSON.stringify({ ...turn, id: turn.id ?? parsed.id ?? lineId(index) })
      } catch { return line }
    })
    if (!found) return false
    const data = next.join('\n')
    const scratch = `${file}.${process.pid}.tmp`
    await writeFile(scratch, data.endsWith('\n') ? data : `${data}\n`)
    await renameWithRetry(scratch, file)
    compactAt.delete(file)
    return true
  }, file).then(written => { if (written) for (const listener of turnListeners) listener(botId, turn); return written })
}

export function moveBotTurnLast(paths: VaultPaths, botId: string, key: string): Promise<boolean> {
  const file = chatPath(paths, botId)
  return serialized(paths, async () => {
    const lines = (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(line => line.trim())
    const at = lines.findIndex(line => { try { return (JSON.parse(line) as BotTurn).key === key } catch { return false } })
    if (at < 0) return false
    const behind = (line: string): boolean => { try { const row = JSON.parse(line) as BotTurn; return row.role === 'user' && !!row.inbox && !row.aside } catch { return false } }
    const moved = [lines[at]!, ...lines.slice(at + 1).filter(behind)], rest = lines.filter((line, index) => index < at || index > at && !behind(line))
    if (lines.slice(-moved.length).join('\n') === moved.join('\n')) return false
    const scratch = `${file}.${process.pid}.tmp`
    await writeFile(scratch, `${[...rest, ...moved].join('\n')}\n`)
    await renameWithRetry(scratch, file)
    compactAt.delete(file)
    return true
  }, file).then(moved => { if (moved) for (const listener of turnListeners) listener(botId); return moved })
}

export const keptTurn = async (paths: VaultPaths, botId: string, key: string): Promise<BotTurn | undefined> => (await storedRows(paths, botId, Infinity)).find(one => one.key === key)

export function archiveBotTranscript(paths: VaultPaths, botId: string, now: Date = new Date()): Promise<void> {
  const live = chatPath(paths, botId)
  return serialized(paths, async () => {
    try {
      const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
      await renameWithRetry(live, join(paths.cache, CHAT_DIR, `${botId}.${stamp}.jsonl`))
      compactAt.delete(live)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }, live)
}

const speaker = (value: unknown): value is { id: string; name: string } => !!value && typeof (value as { id?: unknown }).id === 'string' && typeof (value as { name?: unknown }).name === 'string'
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(one => typeof one === 'string')
const SENT_STATES = ['queued', 'running', 'done', 'partial', 'failed', 'waiting', 'stopped']

function sentMark(value: unknown): SentMark | undefined {
  const one = value as SentMark | undefined
  if (!one || typeof one.job !== 'string' || !Array.isArray(one.parts) || !one.parts.every(id => typeof id === 'string') || !SENT_STATES.includes(one.state)) return undefined
  const to = speaker(one.to) ? { id: one.to.id, name: one.to.name } : undefined
  const helpers = Number.isInteger(one.helpers) && (one.helpers as number) > 0 ? one.helpers : undefined
  if (!to && !helpers) return undefined
  return { job: one.job, parts: [...one.parts], state: one.state, ...(to ? { to } : {}), ...(helpers ? { helpers } : {}) }
}

const CARD_FATES = ['approved', 'declined', 'expired', 'closed']

function cardMark(value: unknown): CardMark | undefined {
  const one = value as CardMark | undefined
  if (!one || ![one.task, one.id, one.words, one.url, one.host].every(field => typeof field === 'string') || one.fate !== undefined && !CARD_FATES.includes(one.fate)) return undefined
  return { task: one.task, id: one.id, words: one.words, url: one.url, host: one.host, ...(one.fate ? { fate: one.fate } : {}) }
}

function said({ role, text, attachments, typed }: Pick<BotTurn, 'role' | 'text' | 'attachments' | 'typed'>): { text: string; options?: string[] } {
  if (role !== 'assistant') {
    const note = !typed && attachments?.length ? withAttached('', attachments) : ''
    return { text: note && (text === note || text.endsWith(`\n\n${note}`)) ? text.slice(0, -note.length).trimEnd() : text }
  }
  const ask = parseAsk(text)
  if (ask) return { text: ask.question, ...(ask.options.length ? { options: ask.options } : {}) }
  return { text: withoutReplies(text) }
}

function heardMark(value: unknown): HeardMark | undefined {
  const one = value as HeardMark | undefined
  if (!one || typeof one.from !== 'string' || typeof one.question !== 'string' || !HEARD_STATES.includes(one.state) || [one.answer, one.reason].some(field => field !== undefined && typeof field !== 'string')) return undefined
  return { from: one.from, question: one.question, state: one.state, ...(one.answer !== undefined ? { answer: one.answer } : {}), ...(one.reason !== undefined ? { reason: one.reason } : {}), ...(texts(one.files) ? { files: one.files } : {}) }
}

const roomEvent = (event: RoomEvent | undefined): event is RoomEvent => event?.kind === 'renamed' ? typeof event.name === 'string' : (event?.kind === 'joined' || event?.kind === 'left') && speaker(event.who)

export function readTurn({ by, mentions, options, sent, job, part, event, card, heard, ...turn }: BotTurn): BotTurn {
  const shown = said(turn)
  const mark = sentMark(sent), asked = cardMark(card), log = heardMark(heard)
  return { ...turn, text: shown.text, ...(roomEvent(event) ? { event } : {}), ...(asked ? { card: asked } : {}), ...(log ? { heard: log } : {}), ...(speaker(by) ? { by: { id: by.id, name: by.name } } : {}), ...(texts(mentions) ? { mentions } : {}), ...(texts(options) ? { options } : shown.options ? { options: shown.options } : {}), ...(mark ? { sent: mark } : {}), ...(typeof job === 'string' ? { job } : {}), ...(typeof part === 'string' ? { part } : {}) }
}

const lineId = (line: number): string => `r${line}`

const unanswered = (row: BotTurn): boolean => !!row.inbox || !!row.unresolved

async function storedRows(paths: VaultPaths, botId: string, limit: number, andUnanswered = false): Promise<BotTurn[]> {
  try {
    const raw = await readFile(chatPath(paths, botId), 'utf8')
    const rows: BotTurn[] = []
    let end = raw.length, at = 1
    for (let cut = raw.indexOf('\n'); cut >= 0; cut = raw.indexOf('\n', cut + 1)) at++
    const count = limit === Infinity ? Number.MAX_SAFE_INTEGER : Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : TRANSCRIPT_CAP
    while (end > 0 && (andUnanswered || rows.length < count)) {
      const start = raw.lastIndexOf('\n', end - 1)
      const line = raw.slice(start + 1, end)
      end = start
      at--
      const past = rows.length >= count
      if (!line.trim() || past && !line.includes('"inbox"') && !line.includes('"unresolved"')) continue
      try {
        const parsed = JSON.parse(line) as BotTurn
        if ((parsed?.role === 'user' || parsed?.role === 'assistant') && typeof parsed?.text === 'string' && (!past || unanswered(parsed))) rows.push(parsed.id ? parsed : { ...parsed, id: lineId(at) })
      } catch {
      }
    }
    return rows.reverse()
  } catch {
    return []
  }
}

export async function readBotTranscript(paths: VaultPaths, botId: string, limit = TRANSCRIPT_CAP): Promise<BotTurn[]> {
  return (await storedRows(paths, botId, limit)).map(readTurn)
}

export async function readBotTurnsWithUnanswered(paths: VaultPaths, botId: string, limit: number): Promise<BotTurn[]> {
  return (await storedRows(paths, botId, limit, true)).map(readTurn)
}

export function recommendBots(
  notes: { context?: string; title: string }[],
  existingNames: string[],
  dismissedNames: string[] = [],
): BotSuggestion[] {
  const taken = new Set([...existingNames, ...dismissedNames].map(suggestionKey))
  const byContext = new Map<string, number>()
  for (const note of notes) {
    const ctx = note.context?.trim()
    if (!ctx) continue
    byContext.set(ctx, (byContext.get(ctx) ?? 0) + 1)
  }
  const suggestions: BotSuggestion[] = []
  const ranked = [...byContext.entries()].filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1])
  for (const [ctx, count] of ranked.slice(0, 2)) {
    const name = `${ctx} assistant`
    if (taken.has(name.toLowerCase())) continue
    suggestions.push({
      name,
      purpose: `Answers questions and keeps track of decisions in the user's "${ctx}" work, grounded in the memories filed there.`,
      reason: `${count} memories in "${ctx}"`,
    })
  }
  if (!taken.has('research scout')) {
    suggestions.push({
      name: 'Research scout',
      purpose:
        'Takes research goals, searches the memory first, browses the web in its own Chrome when the vault is not enough, and returns cited proposals for review.',
      reason: 'runs web errands',
    })
  }
  return suggestions.slice(0, 3)
}
