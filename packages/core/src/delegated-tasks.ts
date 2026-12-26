import { readFileInTurn, writeJsonFile } from './json-file.js'
import { constants, copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { HANDED_BACK } from './prompt.js'
import { outside } from './outside.js'
import { scriptLanguage } from './task-proposal.js'
import type { VaultPaths } from './vault.js'
import type { FileCard } from './agent-loop.js'
import { readableRecord, trimSuperseded, type JobRecord } from './job-record.js'
import { isRoom } from './friend-room.js'
import { askCard, closeJob, endedAlike, endedTag, fateTag, jobDeadline, jobDraft, jobDue, jobParts, markTold, PART_CAUSES, PART_REASONS, partLabel, requestFiles, resultOwed, resultFacts, RESULT_TABLE, transitionJob, type HelperName, type JobDraft, type PartCause, type PartReason } from './job-ledger.js'

type TaskState = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped'

interface TaskApproval {
  id: string
  words: string
  host: string
  url: string
  at: string
  answer?: 'approve' | 'approve-task' | 'decline'
  settled?: boolean
  ended?: 'expired' | 'closed'
}

export type MemberState = 'hired' | 'working' | 'waiting' | 'reviewing' | 'done' | 'failed' | 'released'
interface MemberFact { text: string; url: string; site: string; date?: string; listing?: true; rest?: true; name?: string; instead?: string[] }
export interface MemberData { facts: MemberFact[]; nothing?: { latest?: MemberFact }; items?: string[]; note?: string }
type Titles = Readonly<Record<string, string>>
interface HandBackItem { text: string; sources: string[]; date?: string; titles?: Titles }
export interface HandBack { items: HandBackItem[]; status: 'done' | 'partial' | 'nothing' }
export const handedText = (item: HandBackItem): string => item.date ? `${item.text} (${item.date})` : item.text
const SOURCE_LINK = /^\[[^\]]*\]\((https?:\/\/\S+)\)$/
const LINK_TITLE_CHARS = 60
export const sourceAddress = (source: string): string | undefined => SOURCE_LINK.exec(source)?.[1] ?? (/^https?:\/\/\S+$/.test(source) ? source : undefined)
export function sourceLink(source: string, titles?: Titles): string {
  const address = sourceAddress(source)
  if (!address || address !== source) return source
  const title = Array.from((titles?.[address] ?? '').replace(/[[\]\s]+/g, ' ').trim()).slice(0, LINK_TITLE_CHARS).join('').trim()
  return `[${title || (URL.canParse(address) ? new URL(address).hostname.replace(/^www\./, '') : address)}](${address})`
}
export interface TeamMember { id: string; parentId: string | null; depth: number; role: string; brief: string; botId?: string; friend?: string; friendBot?: string; background?: true; then?: { botId: string; who: string; brief: string; voice?: string }; givenBy?: { task: string; part: string; botId?: string }; askedBy?: string; voice?: string; deliverable?: string; lookup?: boolean; make?: true; own?: true; measure?: string; title?: string; want?: number; period?: { from: string; to: string }; handBack?: HandBack; peer?: { inbox: string; taskId?: string; note?: true }; state: MemberState; result?: string; cards?: FileCard[]; sources?: string[]; late?: true; unfinished?: true; ended?: PartReason; cause?: PartCause; failing?: string; attempts?: { by: string; ended: PartReason }[]; helper?: true; told?: true; data?: MemberData; review?: { ok: boolean; note: string }; sessionKey: string; hiredAt: string; askedAt?: string; finishedAt?: string }
export interface TaskTeam { members: TeamMember[]; ask?: string; told?: string[]; hires: number; maxHires: number; maxDepth: number; big: boolean; lateTold?: true; lateDone?: true }
export const TEAM_MAX_HIRES = 6
export const peerItemId = (job: string, part: string, attempt = 0): string => `peer:${job}:${part}${attempt ? `:${attempt}` : ''}`
export const TEAM_MAX_DEPTH = 2
const TEAM_MAX_RUNNING = 8
const SELF_MAX_PARTS = 2
const SELF_MAX_DEPTH = 1
export const hireCap = (team: TaskTeam): number => Math.min(team.maxHires, TEAM_MAX_HIRES)
export const detached = (m: TeamMember): boolean => !!m.friend && !!m.late
export const backgroundOpen = (task: DelegatedTask): boolean => (task.team?.members ?? []).some(m => m.background && (m.state === 'hired' || m.state === 'working') && !detached(m))
export function createMember(task: DelegatedTask, parentId: string | null, part: Omit<TeamMember, 'id' | 'parentId' | 'depth' | 'state' | 'sessionKey' | 'hiredAt'>, at: string, reserved = false): TeamMember {
  if (!task.team) throw new Error('No team on this task.')
  const id = `m${Math.max(0, ...task.team.members.map(m => Number(m.id.slice(1)) || 0)) + 1}`
  const member: TeamMember = { ...part, ...(part.peer ? { peer: { ...part.peer, inbox: peerItemId(task.id, id) } } : {}), id, parentId, depth: (task.team.members.find(m => m.id === parentId)?.depth ?? 0) + 1, state: 'hired', sessionKey: part.peer ? '' : `team-${task.id}-${id}`, hiredAt: at }
  task.team.members.push(member)
  if (!reserved) task.team.hires++
  return member
}

export function startMember(member: TeamMember): TeamMember | undefined {
  if (member.state !== 'hired') return undefined
  member.state = 'working'
  return structuredClone(member)
}

export function releaseMember(member: TeamMember, at: string): string | undefined {
  if (member.state === 'released') return undefined
  member.state = 'released'
  member.finishedAt ??= at
  return member.sessionKey
}

export function releaseMembers(team: TaskTeam, at: string): string[] {
  return team.members.flatMap(m => { const key = releaseMember(m, at); return key ? [key] : [] })
}
const MEMBER_STATES = ['hired', 'working', 'waiting', 'reviewing', 'done', 'failed', 'released']
const fileCards = (list: unknown): boolean => list === undefined || Array.isArray(list) && list.every(card => typeof card?.name === 'string' && typeof card.href === 'string')
const count = (n: unknown): boolean => Number.isInteger(n) && (n as number) >= 0
function validTeam(team: Partial<TaskTeam> | null): boolean {
  return !!team && Array.isArray(team.members) && (team.ask === undefined || typeof team.ask === 'string') && (team.told === undefined || Array.isArray(team.told) && team.told.every(line => typeof line === 'string')) && count(team.hires) && count(team.maxHires) && count(team.maxDepth) && typeof team.big === 'boolean' && team.members.every(m =>
    typeof m?.id === 'string' && typeof m.role === 'string' && typeof m.brief === 'string' && typeof m.sessionKey === 'string' && (m.peer === undefined ? !!m.sessionKey : typeof m.peer.inbox === 'string' && !m.sessionKey) && (m.parentId === null || typeof m.parentId === 'string')
    && Number.isInteger(m.depth) && m.depth >= 1 && m.depth <= Math.max(team.maxDepth!, TEAM_MAX_DEPTH) && MEMBER_STATES.includes(m.state) && (m.result === undefined || typeof m.result === 'string')
    && fileCards(m.cards)
    && (m.askedBy === undefined || typeof m.askedBy === 'string')
    && (m.want === undefined || Number.isInteger(m.want) && m.want > 0)
    && (m.ended === undefined || PART_REASONS.includes(m.ended)) && (m.cause === undefined || PART_CAUSES.includes(m.cause)) && (m.failing === undefined || typeof m.failing === 'string') && (m.told === undefined || m.told === true)
    && (m.attempts === undefined || Array.isArray(m.attempts) && m.attempts.every(one => typeof one?.by === 'string' && PART_REASONS.includes(one.ended))) && (m.helper === undefined || m.helper === true) && (m.own === undefined || m.own === true)
    && (m.period === undefined || /^\d{4}-\d{2}-\d{2}$/.test(m.period.from) && /^\d{4}-\d{2}-\d{2}$/.test(m.period.to) && m.period.from <= m.period.to)
    && (m.handBack === undefined || Array.isArray(m.handBack.items) && ['done', 'partial', 'nothing'].includes(m.handBack.status) && m.handBack.items.every(item => typeof item.text === 'string' && Array.isArray(item.sources) && item.sources.every(source => typeof source === 'string') && (item.date === undefined || typeof item.date === 'string')))
    && Number.isFinite(Date.parse(m.hiredAt)))
}

export interface DelegatedTask {
  id: string
  goal: string
  botId: string
  state: TaskState
  turns: number
  tokensUsed?: number
  work?: number
  createdAt: string
  updatedAt: string
  finishedAt?: string
  question?: string
  approvals: TaskApproval[]
  result?: string
  log: { at: string; line: string }[]
  unshown?: string
  team?: TaskTeam
  awaitingEmployees?: boolean
  record?: JobRecord
  scheduled?: true
  lent?: true
  context?: string
  answered?: true
  dueAt?: string
  inbox?: string
  room?: string
  raisedIn?: string
  from?: { botId: string; job: string; part: string; hop: number; root: string; path: string[]; attempt?: number }
  gaveUp?: { as: 'failed' | 'nothing'; cause?: PartCause; line?: string }
  steps?: string[]
  handBack?: HandBack
  saved?: FileCard[]
  close?: { key: string; covers: string[]; phase: 'needed' | 'drafting' | 'ready' | 'delivered' | 'stopped'; draft?: string; fixedKind?: 'limit' | 'usage' | 'sign-in'; calls: number; files?: FileCard[]; asked?: string; final?: boolean }
}

export const TASK_MAX_TURNS = 50
export const TASK_TOKEN_BUDGET = 300_000
export const rootOf = (task: Pick<DelegatedTask, 'id' | 'from'>): string => task.from?.root ?? task.id
export const personStarted = (task: Pick<DelegatedTask, 'id' | 'from'>, tasks: readonly Pick<DelegatedTask, 'id' | 'from' | 'scheduled'>[]): boolean => tasks.some(one => one.id === rootOf(task) && !one.from && !one.scheduled)
export const rootSpent = (tasks: readonly DelegatedTask[], root: string): number => tasks.reduce((sum, task) => rootOf(task) === root ? sum + (task.tokensUsed ?? 0) : sum, 0)
export const rootLeft = (tasks: readonly DelegatedTask[], root: string): number => Math.max(0, TASK_TOKEN_BUDGET - rootSpent(tasks, root))
const within = (tasks: readonly DelegatedTask[], task: DelegatedTask): readonly DelegatedTask[] => tasks.some(one => one.id === task.id) ? tasks.map(one => one.id === task.id ? task : one) : [...tasks, task]
export const jobSpent = (task: DelegatedTask, tasks: readonly DelegatedTask[]): boolean => rootLeft(within(tasks, task), rootOf(task)) <= 0 || task.turns >= TASK_MAX_TURNS
const AT_WORK: readonly MemberState[] = ['hired', 'working', 'waiting', 'reviewing']
export const memberOpen = (m: Pick<TeamMember, 'state'>): boolean => AT_WORK.includes(m.state)
export const partOpen = (task: DelegatedTask | undefined, part: string): boolean => !!task?.team?.members.some(m => m.id === part && memberOpen(m))
export function hireRefusal(task: DelegatedTask, parentId: string | null, parts: number, own: number, tasks: readonly DelegatedTask[]): string | undefined {
  const team = task.team!, parent = team.members.find(m => m.id === parentId), depth = (parent?.depth ?? 0) + 1
  const cap = hireCap(team), deepest = Math.min(team.maxDepth, TEAM_MAX_DEPTH), left = cap - team.hires
  const open = tasks.filter(t => t.id !== task.id && !['done', 'failed', 'stopped'].includes(t.state)).concat(task).flatMap(t => (t.team?.members ?? []).filter(m => AT_WORK.includes(m.state)).map(m => ({ m, own: !!m.own && t.botId === task.botId })))
  const selfOpen = open.filter(one => one.own).length
  if (depth > deepest) return `Depth limit: a depth-${deepest} member cannot hire. Do this part yourself.`
  if (own && depth > SELF_MAX_DEPTH) return `Depth limit: a part of your own runs at depth ${SELF_MAX_DEPTH} only. Do this part yourself.`
  if (parts > left) return `Hire budget: ${team.hires} of ${cap} used, ${left} left. Hire at most ${left} or do the work yourself.`
  if (own && selfOpen + own > SELF_MAX_PARTS) return `Own part limit: ${selfOpen} of ${SELF_MAX_PARTS} of your own parts are working. Wait for one to finish or do this part now.`
  if (open.length + parts > TEAM_MAX_RUNNING) return `Running limit: ${open.length} of ${TEAM_MAX_RUNNING} parts are working across the app. Hire at most ${Math.max(0, TEAM_MAX_RUNNING - open.length)} or do the work yourself.`
  if (jobSpent(task, tasks)) return `Job limit: this job used its ${TASK_TOKEN_BUDGET} tokens or ${TASK_MAX_TURNS} steps. Finish with what exists.`
  return undefined
}
const LOG_LINES = 60
const KEEP_FINISHED = 100

const file = (paths: VaultPaths) => join(paths.cache, 'tasks.json')

const readable = (t: Partial<DelegatedTask> | null): t is DelegatedTask => typeof t?.id === 'string' && typeof t.goal === 'string' && typeof t.botId === 'string' && ['queued', 'running', 'waiting', 'done', 'failed', 'stopped'].includes(t.state!) && Number.isInteger(t.turns) && t.turns! >= 0 && (t.tokensUsed === undefined || Number.isSafeInteger(t.tokensUsed) && t.tokensUsed >= 0) && Number.isFinite(Date.parse(t.createdAt!)) && Number.isFinite(Date.parse(t.updatedAt!)) && Array.isArray(t.approvals) && Array.isArray(t.log) && (t.team === undefined || validTeam(t.team))

export const WAITING_ON_TEAM_LOG = 'Waiting for the employees\' report'
const spokeAfterLate = (task: DelegatedTask): boolean => task.state === 'waiting' && !!task.answered && !!task.result?.trim() && task.log.at(-1)?.line === WAITING_ON_TEAM_LOG

function fromOlderApp(task: DelegatedTask): DelegatedTask {
  if (task.lent === undefined && isRoom(task.botId) && !task.team && !task.scheduled) task.lent = true
  const team = task.team
  if (!team?.lateTold || team.members.some(m => m.told)) return task
  if (spokeAfterLate(task)) markTold(task, jobParts(task).filter(m => !m.late).map(m => m.id))
  else { delete team.lateTold; delete team.lateDone }
  return task
}

const TASKS_VERSION = 2
interface TaskFile { tasks: DelegatedTask[]; unreadable: unknown[] }
async function readTasks(paths: VaultPaths): Promise<TaskFile> {
  let raw: { version?: unknown; tasks?: unknown; unreadable?: unknown }
  try { raw = JSON.parse((await readFileInTurn(file(paths))).toString('utf8')) as typeof raw } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { tasks: [], unreadable: [] }
    throw error
  }
  if (!raw || !Array.isArray(raw.tasks)) throw new Error('Invalid saved tasks; the file was preserved.')
  const tasks: DelegatedTask[] = [], unreadable = Array.isArray(raw.unreadable) ? [...raw.unreadable] : []
  for (const one of raw.tasks as (Partial<DelegatedTask> | null)[]) {
    if (!readable(one)) { unreadable.push(one); continue }
    if (one.record !== undefined) { const record = readableRecord(one.record); if (record) one.record = record; else delete one.record }
    if (one.scheduled !== undefined && one.scheduled !== true) delete one.scheduled
    if (one.answered !== undefined && one.answered !== true) delete one.answered
    if (one.lent !== undefined && one.lent !== true) delete one.lent
    tasks.push(raw.version === TASKS_VERSION ? one : fromOlderApp(one))
  }
  return { tasks, unreadable }
}

const copied = new Set<string>()
async function keepFirstCopy(target: string): Promise<void> {
  if (copied.has(target)) return
  try { await copyFile(target, join(target, '..', 'tasks.pre-step4.json'), constants.COPYFILE_EXCL) } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EEXIST' && code !== 'ENOENT') throw error
  }
  copied.add(target)
}

async function writeTasks(paths: VaultPaths, { tasks, unreadable }: TaskFile): Promise<void> {
  await mkdir(paths.cache, { recursive: true })
  const target = file(paths)
  await writeJsonFile(target, { version: TASKS_VERSION, tasks, ...(unreadable.length ? { unreadable } : {}) }, { space: 2 })
}

let queue: Promise<unknown> = Promise.resolve()
function mutate<T>(paths: VaultPaths, work: (tasks: DelegatedTask[]) => T | Promise<T>): Promise<T> {
  const next = queue.then(async () => {
    await keepFirstCopy(file(paths))
    const { tasks, unreadable } = await readTasks(paths)
    const out = await work(tasks)
    trimSuperseded(tasks)
    const finished = tasks.filter((t) => ['done', 'failed', 'stopped'].includes(t.state))
    const drop = new Set(finished.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(KEEP_FINISHED).map((t) => t.id))
    await writeTasks(paths, { tasks: tasks.filter((t) => !drop.has(t.id)), unreadable })
    return out
  })
  queue = next.catch(() => undefined)
  return next
}

export const listTasks = async (paths: VaultPaths): Promise<DelegatedTask[]> => (await readTasks(paths)).tasks

export function changeTasks<T>(paths: VaultPaths, work: (tasks: DelegatedTask[]) => T): Promise<T> {
  return mutate(paths, work)
}

export async function createTask(paths: VaultPaths, goal: string, botId: string, now = new Date()): Promise<DelegatedTask> {
  const text = goal.trim()
  if (!text) throw new Error('Say what the task is.')
  const at = now.toISOString()
  const task: DelegatedTask = { id: `t-${now.getTime().toString(36)}-${randomBytes(3).toString('hex')}`, goal: text, botId, state: 'queued', turns: 0, createdAt: at, updatedAt: at, dueAt: new Date(now.getTime() + 60_000).toISOString(), approvals: [], log: [] }
  return mutate(paths, (tasks) => { tasks.push(task); return task })
}

export function updateTask(paths: VaultPaths, id: string, change: (task: JobDraft, tasks: readonly DelegatedTask[]) => void, now = new Date()): Promise<DelegatedTask | undefined> {
  return mutate(paths, async (tasks) => {
    const index = tasks.findIndex((t) => t.id === id)
    if (index < 0) return undefined
    const original = tasks[index]!
    const hadTeam = !!original.team
    const draft = jobDraft(original)
    change(draft, tasks)
    const { close, ...rest } = draft
    const task: DelegatedTask = close ? { ...rest, close } : rest
    if (!hadTeam && task.team && task.dueAt) task.dueAt = new Date(jobDeadline(task)).toISOString()
    task.updatedAt = now.toISOString()
    if (['done', 'failed', 'stopped'].includes(task.state)) task.finishedAt ??= task.updatedAt
    task.log = task.log.slice(-LOG_LINES)
    tasks[index] = task
    return structuredClone(task)
  })
}

export function logTask(task: DelegatedTask, line: string, now = new Date()): void {
  task.log.push({ at: now.toISOString(), line: line.slice(0, 300) })
}

const RESUME_MAX = 2
const OWN_STARTS = 2
const APP_RESTARTED = 'Failed: the app restarted while this member was working.'
const RESUME_STALE_MS = 24 * 60 * 60 * 1000
const RECORD_CARD_CHARS = 2000
const OPEN_PART: readonly MemberState[] = ['hired', 'working', 'reviewing']
type ResumeDecision = 'leave' | 'report' | 'resume' | 'park' | 'closed'
function resumeDecision(task: DelegatedTask, now: Date, tasks: readonly DelegatedTask[]): ResumeDecision {
  const parts = task.team?.members ?? []
  const open = parts.some(m => OPEN_PART.includes(m.state) && !m.friend && !m.peer)
  if (!open && (task.question || task.approvals.some(a => !a.answer) || parts.some(m => m.state === 'waiting') || task.state === 'waiting' && !task.awaitingEmployees && !resultOwed(task))) return 'leave'
  if (now.getTime() >= jobDue(task) && !parts.some(m => m.own && OPEN_PART.includes(m.state)) || jobSpent(task, tasks)) return 'report'
  if (!open && parts.some(m => OPEN_PART.includes(m.state) && m.peer)) return 'leave'
  if (!task.dueAt && ((task.record?.resumes ?? 0) >= RESUME_MAX || now.getTime() - Date.parse(task.updatedAt) > RESUME_STALE_MS)) return jobParts(task).length ? 'report' : 'park'
  return parts.some(m => m.background) && !open ? 'report' : 'resume'
}

export type PeerFate = 'wait' | 'land' | 'end'
export function restartJob(task: DelegatedTask, now: Date, tasks: readonly DelegatedTask[] = [task], peer: (member: TeamMember) => PeerFate = () => 'wait'): ResumeDecision {
  if (task.lent) { closeJob(task, 'stopped', 'Stopped: the app closed while its card waited; the step that raised it asks again.'); return 'closed' }
  const at = now.toISOString()
  for (const m of task.team?.members ?? []) {
    if (!OPEN_PART.includes(m.state) || m.friend || !m.botId) continue
    if (!m.peer) Object.assign(m, { peer: { inbox: peerItemId(task.id, m.id) }, sessionKey: '' })
    if (peer(m) === 'end') Object.assign(m, { ended: 'error', state: 'failed', result: 'Failed: the request was lost when the app restarted.', finishedAt: at, cards: requestFiles(tasks, task.id, m.id) })
    else if (now.getTime() >= jobDue(task)) m.late = true
  }
  for (const m of task.team?.members ?? []) {
    if (!m.own || m.state !== 'working') continue
    m.attempts = [...(m.attempts ?? []), { by: partName(m), ended: 'stopped' }]
    if (m.attempts.length >= OWN_STARTS) Object.assign(m, { ended: 'stopped', state: 'failed', result: APP_RESTARTED, finishedAt: at })
  }
  const decision = resumeDecision(task, now, tasks)
  const record = task.record ??= { done: [] }
  record.resumedAt = at
  for (const a of task.approvals) if (a.answer) a.settled = true
  for (const m of task.team?.members ?? []) {
    if (!OPEN_PART.includes(m.state) || m.peer) continue
    if (m.friend) { m.late = true; continue }
    if (decision === 'resume' && m.own) m.state = 'hired'
    else if (decision === 'resume' && now.getTime() < jobDue(task)) Object.assign(m, { state: 'hired', hiredAt: at, background: true })
    else Object.assign(m, { ended: now.getTime() >= jobDue(task) ? 'timed-out' : m.state === 'hired' ? 'never-started' : 'stopped', state: 'failed', result: APP_RESTARTED, finishedAt: at })
  }
  if (decision === 'resume') { record.resumes = (record.resumes ?? 0) + 1; Object.assign(task, transitionJob(task, { type: 'state', state: 'queued' })); delete task.awaitingEmployees }
  else {
    Object.assign(task, transitionJob(task, { type: 'state', state: 'waiting' }))
    if (decision === 'report' || decision === 'leave' && (task.team?.members ?? []).some(m => m.peer && OPEN_PART.includes(m.state))) task.awaitingEmployees = true
    else if (decision === 'park') delete task.awaitingEmployees
  }
  return decision
}

function recordCard(task: DelegatedTask): string[] {
  const record = task.record, open = (task.team?.members ?? []).filter(m => m.state === 'hired' || m.state === 'working')
  const card = [
    'Job record:',
    ...(askCard(task.team) ? [`Ask card: ${askCard(task.team)}`] : []),
    ...(record?.done.length ? ['Done:', ...record.done.slice(-12).map(line => `- ${line.text}`)] : []),
    ...(record?.next ? [`Left: ${record.next}`] : []),
    ...(record?.actions?.length ? ['Committed actions, already made:', ...record.actions.map(one => `- ${one.tool} ${JSON.stringify(one.args)}`)] : []),
    ...(open.length ? [`In the background again; their one result comes here by itself: ${open.map(m => partLabel(task, m)).join('; ')}`] : []),
  ].join('\n').slice(0, RECORD_CARD_CHARS)
  return [card, '', 'The delegated task, verbatim:', task.goal]
}

export const jobPart = (m: TeamMember): boolean => m.parentId === null || !!m.askedBy
export const UNNAMED = 'helper'
export const partName = (m: TeamMember): string => m.role !== UNNAMED ? m.role : m.title || UNNAMED
const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
export const delivered = (m: TeamMember): string => m.state === 'failed' || m.state === 'hired' || m.state === 'working' || m.ended || !m.result?.trim() ? '' : m.result.trim()
const HANDED = /\n\nHanded over by (.+?)(?: \(their job: ([^)\n]*)\))?\. Work from this result[^\n]*:\n/
export function handedFrom(brief: string): { brief: string; from: string; job: string; result: string } | undefined {
  const at = HANDED.exec(brief)
  return at ? { brief: brief.slice(0, at.index), from: at[1]!, job: at[2] ?? '', result: brief.slice(at.index + at[0].length) } : undefined
}
function partLine(task: DelegatedTask, m: TeamMember, cite: (sources: readonly string[], titles?: Titles) => string, helper?: HelperName): string {
  const ended = endedTag(m), name = partLabel(task, m, helper)
  const state = atWork(m) && m.friend ? 'waiting for their bot; its answer comes here by itself' : fateTag(m)
  const tag = `[${state}${m.told ? ', already in your result message' : ''}]`
  const back = atWork(m) && !m.friend ? '' : m.handBack ? m.handBack.items.map(item => `${handedText(item)}${cite(item.sources, item.titles)}`).join('\n') : m.result ? `${m.result}${cite(m.sources ?? [])}` : cite(m.sources ?? [])
  const said = ended && m.failing ? [back, `What failed: ${m.failing}`].filter(Boolean).join('\n') : back
  return `- ${name} ${tag}${m.helper ? ' (a helper took it over)' : ''}${m.then && ended ? ` → ${m.then.who} [not started]` : ''}${said ? `:\n${outside(said, partName(m))}` : ''}`
}
function resultCard(task: DelegatedTask, helper?: HelperName): string[] {
  const seen: string[] = []
  const cite = (sources: readonly string[], titles?: Titles): string => sources.length ? `[${[...new Set(sources)].map(source => seen.includes(source) ? `${seen.indexOf(source) + 1}` : `${seen.push(source)}:${sourceLink(source, titles)}`).join(', ')}]` : ''
  return ['', ...(endedAlike(task) ? [] : ['Results:', ...jobParts(task).map(m => partLine(task, m, cite, helper))]), resultFacts(task, helper), '', 'Ask card:', askCard(task.team) || task.goal]
}

export const appTurn = (goal: string): string => `The app wrote this; write every sentence for the person in ${scriptLanguage(goal) || 'their language'}, whatever language the results are in.`
export function continuationPrompt(task: DelegatedTask, reason: 'limit' | 'restart' | 'answer' | 'approved' | 'report', detail = '', helper?: HelperName): string {
  const lead = {
    limit: 'Continue the delegated task where the last turn stopped. Do not repeat work already confirmed; re-read the current state first.',
    restart: 'The app restarted mid-job. The person was already told the job goes on; do only what is left; what the record shows as done stays done.',
    answer: 'The person answered your question. Continue the delegated task with their answer.',
    approved: 'The person decided on the presses you left for them. Where they approved, make exactly that press now; where they declined, leave it. Then finish the unfinished work.',
    report: endedAlike(task) ? HANDED_BACK : `${HANDED_BACK} ${RESULT_TABLE}`,
  }[reason]
  return [lead, appTurn(task.goal), ...(detail ? [detail] : []), ...(reason === 'report' ? resultCard(task, helper) : reason === 'restart' ? ['', ...recordCard(task)] : ['', 'The delegated task, verbatim:', task.goal])].join('\n')
}
