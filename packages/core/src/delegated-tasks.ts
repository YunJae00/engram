import { writeJsonFile } from './json-file.js'
import { constants, copyFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { HANDED_BACK } from './prompt.js'
import { outside } from './outside.js'
import { scriptLanguage } from './task-proposal.js'
import type { VaultPaths } from './vault.js'
import type { FileCard } from './agent-loop.js'
import { readableRecord, trimSuperseded, type JobRecord } from './job-record.js'
import { isRoom } from './friend-room.js'
import { closeJob, fateTag, jobParts, markTold, partActor, partFacts, PART_REASONS, TASK_END_REASONS, cardParts, resultOwed, runningFact, unstartedThen, type PartReason, type TaskEndReason } from './job-ledger.js'

type TaskState = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped'

interface TaskApproval {
  id: string
  words: string
  host: string
  url: string
  at: string
  answer?: 'approve' | 'approve-task' | 'decline'
  settled?: boolean
}

export type MemberState = 'hired' | 'working' | 'waiting' | 'reviewing' | 'done' | 'failed' | 'released'
interface MemberFact { text: string; url: string; site: string; date?: string; listing?: true; rest?: true; name?: string; instead?: string[] }
export interface MemberData { facts: MemberFact[]; nothing?: { latest?: MemberFact }; items?: string[]; note?: string }
interface HandBackItem { text: string; sources: string[]; date?: string }
export interface HandBack { items: HandBackItem[]; status: 'done' | 'partial' | 'nothing' }
export const handedText = (item: HandBackItem): string => item.date ? `${item.text} (${item.date})` : item.text
export interface TeamMember { id: string; parentId: string | null; depth: number; role: string; brief: string; botId?: string; friend?: string; friendBot?: string; background?: true; then?: { botId: string; who: string; brief: string; voice?: string }; givenBy?: { task: string; part: string; botId?: string }; askedBy?: string; voice?: string; deliverable?: string; lookup?: boolean; make?: true; topic?: string; measure?: string; title?: string; want?: number; period?: { from: string; to: string }; handBack?: HandBack; state: MemberState; result?: string; files?: string[]; cards?: FileCard[]; sources?: string[]; late?: true; unfinished?: true; ended?: PartReason; attempts?: number; givenOver?: string; misses?: PartReason[]; told?: true; data?: MemberData; review?: { ok: boolean; note: string }; sessionKey: string; hiredAt: string; finishedAt?: string }
export interface TaskTeam { members: TeamMember[]; ask?: string; hires: number; maxHires: number; maxDepth: number; big: boolean; lateTold?: true; lateDone?: true }
export const TEAM_MAX_HIRES = 6
export const TEAM_MAX_DEPTH = 2
const TEAM_MAX_RUNNING = 8
const SELF_MAX_PARTS = 2
const SELF_MAX_DEPTH = 1
export const MEMBER_RESULT_CHARS = 2000
export const CALLED_IN_MAX = 3
export const CALLED_IN_STEPS = 8
export const CALLED_IN_MS = 20_000
export const hireCap = (team: TaskTeam): number => Math.min(team.maxHires, TEAM_MAX_HIRES)
export const detached = (m: TeamMember): boolean => !!m.friend && !!m.late
export const backgroundOpen = (task: DelegatedTask): boolean => (task.team?.members ?? []).some(m => m.background && (m.state === 'hired' || m.state === 'working') && !detached(m))
export function createMember(task: DelegatedTask, parentId: string | null, part: Omit<TeamMember, 'id' | 'parentId' | 'depth' | 'state' | 'sessionKey' | 'hiredAt'>, at: string, reserved = false): TeamMember {
  if (!task.team) throw new Error('No team on this task.')
  const id = `m${task.team.members.length + 1}`
  const member: TeamMember = { ...part, id, parentId, depth: (task.team.members.find(m => m.id === parentId)?.depth ?? 0) + 1, state: 'hired', sessionKey: `team-${task.id}-${id}`, hiredAt: at }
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

export function endOpenMembers(members: readonly TeamMember[], at: string, reason: PartReason, states: readonly MemberState[], target: 'failed' | 'released'): string[] {
  return members.flatMap(m => {
    if (m.state === 'done' || m.state === 'failed' || m.state === 'released' || !states.includes(m.state)) return []
    m.state = target
    m.ended = reason
    m.finishedAt ??= at
    return [m.sessionKey]
  })
}
export function releaseMembers(team: TaskTeam, at: string, reason: PartReason = 'stopped'): string[] {
  return endOpenMembers(team.members, at, reason, ['hired', 'working', 'waiting', 'reviewing'], 'released')
}
const MEMBER_STATES = ['hired', 'working', 'waiting', 'reviewing', 'done', 'failed', 'released']
const count = (n: unknown): boolean => Number.isInteger(n) && (n as number) >= 0
function validTeam(team: Partial<TaskTeam> | null): boolean {
  return !!team && Array.isArray(team.members) && (team.ask === undefined || typeof team.ask === 'string') && count(team.hires) && count(team.maxHires) && count(team.maxDepth) && typeof team.big === 'boolean' && team.members.every(m =>
    typeof m?.id === 'string' && typeof m.role === 'string' && typeof m.brief === 'string' && typeof m.sessionKey === 'string' && (m.parentId === null || typeof m.parentId === 'string')
    && Number.isInteger(m.depth) && m.depth >= 1 && m.depth <= Math.max(team.maxDepth!, TEAM_MAX_DEPTH) && MEMBER_STATES.includes(m.state) && (m.result === undefined || typeof m.result === 'string' && m.result.length <= MEMBER_RESULT_CHARS)
    && (m.files === undefined || Array.isArray(m.files) && m.files.every(f => typeof f === 'string'))
    && (m.cards === undefined || Array.isArray(m.cards) && m.cards.every(card => typeof card?.name === 'string' && typeof card.href === 'string'))
    && (m.askedBy === undefined || typeof m.askedBy === 'string')
    && (m.want === undefined || Number.isInteger(m.want) && m.want > 0)
    && (m.ended === undefined || PART_REASONS.includes(m.ended)) && (m.told === undefined || m.told === true)
    && (m.attempts === undefined || Number.isInteger(m.attempts) && m.attempts >= 0)
    && (m.givenOver === undefined || typeof m.givenOver === 'string')
    && (m.misses === undefined || Array.isArray(m.misses) && m.misses.every(r => PART_REASONS.includes(r)))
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
  closingCalls?: number
  endReason?: TaskEndReason
  closingFailure?: 'empty-closing-call' | 'closing-call-failed'
  closingDraft?: string
  work?: number
  createdAt: string
  updatedAt: string
  finishedAt?: string
  question?: string
  approvals: TaskApproval[]
  result?: string
  log: { at: string; line: string }[]
  unshown?: string
  unshownKind?: 'stop'
  team?: TaskTeam
  awaitingEmployees?: boolean
  record?: JobRecord
  scheduled?: true
  lent?: true
  context?: string
  answered?: true
}

export const TASK_MAX_TURNS = 50
export const TASK_TOKEN_BUDGET = 300_000
export const TASK_CLOSING_RESERVE = { turns: 2, tokens: 8_192 } as const
const AT_WORK: readonly MemberState[] = ['hired', 'working', 'waiting', 'reviewing']
export function hireRefusal(task: DelegatedTask, parentId: string | null, parts: number, own: number, tasks: readonly DelegatedTask[]): string | undefined {
  const team = task.team!, parent = team.members.find(m => m.id === parentId), depth = (parent?.depth ?? 0) + 1
  const cap = hireCap(team), deepest = Math.min(team.maxDepth, TEAM_MAX_DEPTH), left = cap - team.hires
  const open = tasks.filter(t => t.id !== task.id && !['done', 'failed', 'stopped'].includes(t.state)).concat(task).flatMap(t => (t.team?.members ?? []).filter(m => AT_WORK.includes(m.state)).map(m => ({ m, own: m.botId === t.botId && t.botId === task.botId })))
  const selfOpen = open.filter(one => one.own).length
  if (depth > deepest) return `Depth limit: a depth-${deepest} member cannot hire. Do this part yourself.`
  if (own && depth > SELF_MAX_DEPTH) return `Depth limit: a part of your own runs at depth ${SELF_MAX_DEPTH} only. Do this part yourself.`
  if (parts > left) return `Hire budget: ${team.hires} of ${cap} used, ${left} left. Hire at most ${left} or do the work yourself.`
  if (own && selfOpen + own > SELF_MAX_PARTS) return `Own part limit: ${selfOpen} of ${SELF_MAX_PARTS} of your own parts are working. Wait for one to finish or do this part now.`
  if (open.length + parts > TEAM_MAX_RUNNING) return `Running limit: ${open.length} of ${TEAM_MAX_RUNNING} parts are working across the app. Hire at most ${Math.max(0, TEAM_MAX_RUNNING - open.length)} or do the work yourself.`
  if ((task.tokensUsed ?? 0) >= TASK_TOKEN_BUDGET - TASK_CLOSING_RESERVE.tokens || task.turns >= TASK_MAX_TURNS - TASK_CLOSING_RESERVE.turns) return 'Job limit: the work allowance is used. Finish with what exists.'
  return undefined
}
const LOG_LINES = 60
const KEEP_FINISHED = 100

const file = (paths: VaultPaths) => join(paths.cache, 'tasks.json')

const readable = (t: Partial<DelegatedTask> | null): t is DelegatedTask => typeof t?.id === 'string' && typeof t.goal === 'string' && typeof t.botId === 'string' && ['queued', 'running', 'waiting', 'done', 'failed', 'stopped'].includes(t.state!) && Number.isInteger(t.turns) && t.turns! >= 0 && (t.tokensUsed === undefined || Number.isSafeInteger(t.tokensUsed) && t.tokensUsed >= 0) && (t.closingCalls === undefined || Number.isInteger(t.closingCalls) && t.closingCalls >= 0) && (t.closingDraft === undefined || typeof t.closingDraft === 'string') && (t.unshownKind === undefined || t.unshownKind === 'stop') && (t.endReason === undefined || TASK_END_REASONS.includes(t.endReason)) && (t.closingFailure === undefined || t.closingFailure === 'empty-closing-call' || t.closingFailure === 'closing-call-failed') && Number.isFinite(Date.parse(t.createdAt!)) && Number.isFinite(Date.parse(t.updatedAt!)) && Array.isArray(t.approvals) && Array.isArray(t.log) && (t.team === undefined || validTeam(t.team))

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
  try { raw = JSON.parse(await readFile(file(paths), 'utf8')) as typeof raw } catch (error) {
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
  const task: DelegatedTask = { id: `t-${now.getTime().toString(36)}-${randomBytes(3).toString('hex')}`, goal: text, botId, state: 'queued', turns: 0, createdAt: at, updatedAt: at, approvals: [], log: [] }
  return mutate(paths, (tasks) => { tasks.push(task); return task })
}

export function updateTask(paths: VaultPaths, id: string, change: (task: DelegatedTask, tasks: readonly DelegatedTask[]) => void, now = new Date(), beforeWrite?: (task: DelegatedTask) => Promise<void>): Promise<DelegatedTask | undefined> {
  return mutate(paths, async (tasks) => {
    const task = tasks.find((t) => t.id === id)
    if (!task) return undefined
    change(task, tasks)
    task.updatedAt = now.toISOString()
    if (['done', 'failed', 'stopped'].includes(task.state)) task.finishedAt ??= task.updatedAt
    task.log = task.log.slice(-LOG_LINES)
    await beforeWrite?.(task)
    return structuredClone(task)
  })
}

export function logTask(task: DelegatedTask, line: string, now = new Date()): void {
  task.log.push({ at: now.toISOString(), line: line.slice(0, 300) })
}

const RESUME_MAX = 2
const RESUME_STALE_MS = 24 * 60 * 60 * 1000
const RECORD_CARD_CHARS = 2000
const OPEN_PART: readonly MemberState[] = ['hired', 'working', 'reviewing']
type ResumeDecision = 'leave' | 'report' | 'resume' | 'park' | 'closed'
function resumeDecision(task: DelegatedTask, now: Date): ResumeDecision {
  const parts = task.team?.members ?? []
  const open = parts.some(m => OPEN_PART.includes(m.state) && !m.friend)
  if (!open && (task.question || task.approvals.some(a => !a.answer) || parts.some(m => m.state === 'waiting') || task.state === 'waiting' && !task.awaitingEmployees && !resultOwed(task))) return 'leave'
  if ((task.record?.resumes ?? 0) >= RESUME_MAX || now.getTime() - Date.parse(task.updatedAt) > RESUME_STALE_MS) return jobParts(task).length ? 'report' : 'park'
  return parts.some(m => m.background) && !open ? 'report' : 'resume'
}

export function restartJob(task: DelegatedTask, now: Date): ResumeDecision {
  if (task.lent) { closeJob(task, 'failed', 'The app closed while its card waited; the step that raised it asks again.'); return 'closed' }
  const decision = resumeDecision(task, now), at = now.toISOString()
  const record = task.record ??= { done: [] }
  record.resumedAt = at
  for (const a of task.approvals) if (a.answer) a.settled = true
  for (const m of task.team?.members ?? []) {
    if (!OPEN_PART.includes(m.state)) continue
    if (m.friend) { m.late = true; continue }
    if (decision === 'resume') Object.assign(m, { state: 'hired', hiredAt: at, background: true })
    else Object.assign(m, { ended: m.state === 'hired' ? 'never-started' : 'unknown', state: 'failed', result: 'The app restarted while this member was working.', finishedAt: at })
  }
  if (decision === 'resume') { record.resumes = (record.resumes ?? 0) + 1; task.state = 'queued'; delete task.awaitingEmployees }
  else {
    task.state = 'waiting'
    if (decision === 'report') task.awaitingEmployees = true
    else if (decision === 'park') delete task.awaitingEmployees
  }
  return decision
}

function recordCard(task: DelegatedTask): string[] {
  const record = task.record, open = (task.team?.members ?? []).filter(m => m.state === 'hired' || m.state === 'working')
  const card = [
    'Job record:',
    ...(task.team?.ask ? [`Ask card: ${task.team.ask}`] : []),
    ...(record?.done.length ? ['Done:', ...record.done.slice(-12).map(line => `- ${line.text}`)] : []),
    ...(record?.next ? [`Left: ${record.next}`] : []),
    ...(record?.actions?.length ? ['Committed actions, already made:', ...record.actions.map(one => `- ${one.tool} ${JSON.stringify(one.args)}`)] : []),
    ...(open.length ? [`In the background again; their one result comes here by itself: ${open.map(m => `${partActor(m, scriptLanguage(task.goal) === 'Korean')}${m.topic ? ` (${m.topic})` : ''}`).join(', ')}`] : []),
  ].join('\n').slice(0, RECORD_CARD_CHARS)
  return [card, '', 'The delegated task, verbatim:', task.goal]
}

export const jobPart = (m: TeamMember): boolean => m.parentId === null || !!m.askedBy
export const UNNAMED = 'helper'
const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
export const delivered = (m: TeamMember): string => m.state === 'failed' || m.state === 'hired' || m.state === 'working' || m.ended || !m.result?.trim() ? '' : m.result.trim()
const HANDED = /\n\nHanded over by (.+?)(?: \(their job: ([^)\n]*)\))?\. Work from this result[^\n]*:\n/
export function handedFrom(brief: string): { brief: string; from: string; job: string; result: string } | undefined {
  const at = HANDED.exec(brief)
  return at ? { brief: brief.slice(0, at.index), from: at[1]!, job: at[2] ?? '', result: brief.slice(at.index + at[0].length) } : undefined
}
function partLine(m: TeamMember, shared: boolean, cite: (sources: readonly string[]) => string, endCause?: TaskEndReason, korean = false): string {
  const state = atWork(m) && m.friend ? 'waiting for their bot; its answer comes here by itself' : fateTag(m)
  const missing = m.handBack && m.want ? Math.max(0, m.want - new Set(m.handBack.items.map(item => item.text.trim())).size) : 0
  const tag = `[${state}${missing ? `, ${missing} missing` : ''}]`
  const said = atWork(m) && !m.friend ? '' : m.handBack ? m.handBack.items.map(item => `${handedText(item)}${cite(item.sources.filter(source => !m.files?.includes(source)))}`).join('\n') : m.result ? `${m.result}${cite(m.sources ?? [])}` : cite(m.sources ?? [])
  const body = [said, ...(m.handBack && m.files?.length ? [`Files made: ${m.files.join(', ')}`] : [])].filter(Boolean).join('\n')
  return `- ${partActor(m, korean)}${m.topic && (!m.botId || shared || !body) ? ` (${m.topic})` : ''} ${tag}${partFacts(m, endCause)}${unstartedThen(m)}${body ? `:\n${outside(body, partActor(m, korean))}` : ''}`
}
function resultCard(task: DelegatedTask): string[] {
  const shown = cardParts(task)
  const urls: string[] = []
  const cite = (sources: readonly string[]): string => sources.length ? `[${[...new Set(sources)].map(url => urls.includes(url) ? `${urls.indexOf(url) + 1}` : `${urls.push(url)}:${url}`).join(', ')}]` : ''
  return ['', 'Results:', ...shown.map(m => partLine(m, shown.filter(one => one.role === m.role).length > 1, cite, task.endReason, scriptLanguage(task.goal) === 'Korean')), runningFact(task), '', 'Ask card:', task.team?.ask ?? task.goal]
}

export const appTurn = (goal: string): string => `The app wrote this; write every sentence for the person in ${scriptLanguage(goal) || 'their language'}, whatever language the results are in.`
export function continuationPrompt(task: DelegatedTask, reason: 'limit' | 'restart' | 'answer' | 'approved' | 'report', detail = ''): string {
  const lead = {
    limit: 'Continue the delegated task where the last turn stopped. Do not repeat work already confirmed; re-read the current state first.',
    restart: 'The app restarted mid-job. The person was already told the job goes on; do only what is left; what the record shows as done stays done.',
    answer: 'The person answered your question. Continue the delegated task with their answer.',
    approved: 'The person decided on the presses you left for them. Where they approved, make exactly that press now; where they declined, leave it. Then finish the unfinished work.',
    report: HANDED_BACK,
  }[reason]
  return [lead, appTurn(task.goal), ...(detail ? [detail] : []), ...(reason === 'report' ? resultCard(task) : reason === 'restart' ? ['', ...recordCard(task)] : ['', 'The delegated task, verbatim:', task.goal])].join('\n')
}
