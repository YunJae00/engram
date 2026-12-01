import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { renameWithRetry } from './rename-with-retry.js'
import type { VaultPaths } from './vault.js'

export const SOURCE_TITLES_RULE = 'A headline or title a source wrote in another language is given in the person\'s language, not quoted in the original; only names of products, companies and people stay as written.'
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
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DATE_PARTS = /(\d+)\s*(?:[~–-]\s*(\d+)\s*)?(년|월|일)|(?<!\d)(\d{1,4})[./-](\d{1,2})(?:[./-](\d{1,2}))?(?!\d)|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})\b/giu
const dateParts = (text: string): Set<string> => new Set([...text.matchAll(DATE_PARTS)].flatMap(m => {
  const n = (v: string): number => Number(v)
  if (m[3]) return [m[1], m[2]].filter(Boolean).map(v => `${m[3]}${n(v!)}`)
  if (m[7]) return [`월${MONTHS.indexOf(m[7].toLowerCase()) + 1}`, `일${n(m[8]!)}`]
  const [a, b, c] = [m[4]!, m[5]!, m[6]]
  if (!c && a.length < 4 && m[0].includes('.') && !/^[.(]/.test(text.slice(m.index! + m[0].length))) return []
  return c ? [`년${n(a)}`, `월${n(b)}`, `일${n(c)}`] : a.length === 4 ? [`년${n(a)}`, `월${n(b)}`] : [`월${n(a)}`, `일${n(b)}`]
}).concat(/^\s*\d{4}\s*$/.test(text) ? [`년${Number(text.trim())}`] : []))
export const datedText = (f: { text: string; date?: string | undefined }): string => {
  const date = f.date?.trim(), own = dateParts(f.text), parts = [...dateParts(date ?? '')]
  const stated = !date || (parts.length > 0 && parts.every(p => own.has(p)))
  return stated ? f.text : f.text.replace(/([.!?]?)\s*$/u, ` (${date})$1`)
}
export interface MemberData { facts: MemberFact[]; nothing?: { latest?: MemberFact }; items?: string[]; note?: string }
interface HandBackItem { text: string; sources: string[]; date?: string }
export interface HandBack { items: HandBackItem[]; status: 'done' | 'partial' | 'nothing' }
export const handedText = (item: HandBackItem): string => item.date ? `${item.text} (${item.date})` : item.text
export interface TeamMember { id: string; parentId: string | null; depth: number; role: string; brief: string; botId?: string; background?: true; then?: { botId: string; who: string; brief: string; voice?: string }; givenBy?: { task: string; part: string }; voice?: string; deliverable?: string; lookup?: boolean; query?: string; writer?: true; topic?: string; measure?: string; title?: string; want?: number; period?: { from: string; to: string }; handBack?: HandBack; state: MemberState; result?: string; files?: string[]; sources?: string[]; shown?: string[]; said?: string; read?: true; empty?: true; late?: true; unfinished?: true; data?: MemberData; review?: { ok: boolean; note: string }; sessionKey: string; hiredAt: string; finishedAt?: string }
export interface TaskTeam { members: TeamMember[]; ask?: string; hires: number; maxHires: number; maxDepth: number; big: boolean; approvedAt?: string; planTurn?: number; lateTold?: true; lateDone?: true; posted?: string[] }
export const TEAM_MAX_HIRES = 6
export const TEAM_MAX_DEPTH = 2
const TEAM_MAX_RUNNING = 8
const SELF_MAX_PARTS = 2
const SELF_MAX_DEPTH = 1
export const MEMBER_RESULT_CHARS = 2000
export const hireCap = (team: TaskTeam): number => Math.min(team.maxHires, TEAM_MAX_HIRES)
export const backgroundOpen = (task: DelegatedTask): boolean => (task.team?.members ?? []).some(m => m.background && (m.state === 'hired' || m.state === 'working'))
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

export function releaseMembers(team: TaskTeam, at: string): string[] {
  return team.members.flatMap(m => { const key = releaseMember(m, at); return key ? [key] : [] })
}
const MEMBER_STATES = ['hired', 'working', 'waiting', 'reviewing', 'done', 'failed', 'released']
const count = (n: unknown): boolean => Number.isInteger(n) && (n as number) >= 0
function validTeam(team: Partial<TaskTeam> | null): boolean {
  return !!team && Array.isArray(team.members) && (team.ask === undefined || typeof team.ask === 'string') && count(team.hires) && count(team.maxHires) && count(team.maxDepth) && typeof team.big === 'boolean' && team.members.every(m =>
    typeof m?.id === 'string' && typeof m.role === 'string' && typeof m.brief === 'string' && typeof m.sessionKey === 'string' && (m.parentId === null || typeof m.parentId === 'string')
    && Number.isInteger(m.depth) && m.depth >= 1 && m.depth <= Math.max(team.maxDepth!, TEAM_MAX_DEPTH) && MEMBER_STATES.includes(m.state) && (m.result === undefined || typeof m.result === 'string' && m.result.length <= MEMBER_RESULT_CHARS)
    && (m.files === undefined || Array.isArray(m.files) && m.files.every(f => typeof f === 'string'))
    && (m.want === undefined || Number.isInteger(m.want) && m.want > 0)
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
  verified?: boolean
  verificationPending?: boolean
  verificationAttempts?: number
  verificationIssue?: string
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
}

export const TASK_MAX_TURNS = 50
export const TASK_TOKEN_BUDGET = 300_000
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
  if ((task.tokensUsed ?? 0) >= TASK_TOKEN_BUDGET || task.turns >= TASK_MAX_TURNS) return `Job limit: this job used its ${TASK_TOKEN_BUDGET} tokens or ${TASK_MAX_TURNS} steps. Finish with what exists.`
  return undefined
}
const LOG_LINES = 60
const KEEP_FINISHED = 100

const file = (paths: VaultPaths) => join(paths.cache, 'tasks.json')

async function readTasks(paths: VaultPaths): Promise<DelegatedTask[]> {
  try {
    const raw = JSON.parse(await readFile(file(paths), 'utf8')) as { tasks?: unknown }
    if (!Array.isArray(raw.tasks) || raw.tasks.some(t => typeof t?.id !== 'string' || typeof t?.goal !== 'string' || typeof t?.botId !== 'string' || !['queued', 'running', 'waiting', 'done', 'failed', 'stopped'].includes(t.state) || !Number.isInteger(t.turns) || t.turns < 0 || t.tokensUsed !== undefined && (!Number.isSafeInteger(t.tokensUsed) || t.tokensUsed < 0) || !Number.isFinite(Date.parse(t.createdAt)) || !Number.isFinite(Date.parse(t.updatedAt)) || !Array.isArray(t.approvals) || !Array.isArray(t.log) || t.team !== undefined && !validTeam(t.team))) throw new Error('Invalid saved tasks; the file was preserved.')
    return raw.tasks as DelegatedTask[]
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function writeTasks(paths: VaultPaths, tasks: DelegatedTask[]): Promise<void> {
  await mkdir(paths.cache, { recursive: true })
  const target = file(paths), scratch = `${target}.${process.pid}.tmp`
  await writeFile(scratch, JSON.stringify({ tasks }, null, 2))
  await renameWithRetry(scratch, target)
}

let queue: Promise<unknown> = Promise.resolve()
function mutate<T>(paths: VaultPaths, work: (tasks: DelegatedTask[]) => T): Promise<T> {
  const next = queue.then(async () => {
    const tasks = await readTasks(paths)
    const out = work(tasks)
    const finished = tasks.filter((t) => ['done', 'failed', 'stopped'].includes(t.state))
    const drop = new Set(finished.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(KEEP_FINISHED).map((t) => t.id))
    await writeTasks(paths, tasks.filter((t) => !drop.has(t.id)))
    return out
  })
  queue = next.catch(() => undefined)
  return next
}

export const listTasks = (paths: VaultPaths): Promise<DelegatedTask[]> => readTasks(paths)

export async function createTask(paths: VaultPaths, goal: string, botId: string, now = new Date()): Promise<DelegatedTask> {
  const text = goal.trim()
  if (!text) throw new Error('Say what the task is.')
  const at = now.toISOString()
  const task: DelegatedTask = { id: `t-${now.getTime().toString(36)}-${randomBytes(3).toString('hex')}`, goal: text, botId, state: 'queued', turns: 0, createdAt: at, updatedAt: at, approvals: [], log: [] }
  return mutate(paths, (tasks) => { tasks.push(task); return task })
}

export function updateTask(paths: VaultPaths, id: string, change: (task: DelegatedTask, tasks: readonly DelegatedTask[]) => void, now = new Date()): Promise<DelegatedTask | undefined> {
  return mutate(paths, (tasks) => {
    const task = tasks.find((t) => t.id === id)
    if (!task) return undefined
    change(task, tasks)
    task.updatedAt = now.toISOString()
    if (['done', 'failed', 'stopped'].includes(task.state)) task.finishedAt ??= task.updatedAt
    task.log = task.log.slice(-LOG_LINES)
    return structuredClone(task)
  })
}

export function logTask(task: DelegatedTask, line: string, now = new Date()): void {
  task.log.push({ at: now.toISOString(), line: line.slice(0, 300) })
}

export function tasksToResume(tasks: DelegatedTask[]): DelegatedTask[] {
  return tasks.filter((t) => t.state === 'running' || t.state === 'queued')
}

export const CHECK_SCRATCH = '.check'

const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
export const delivered = (m: TeamMember): string => m.state === 'failed' || m.state === 'hired' || m.state === 'working' || !m.result?.trim() || m.result.startsWith('Failed: ') ? '' : m.result.trim()
const HANDED = /\n\nHanded over by (.+?)(?: \(their job: ([^)\n]*)\))?\. Work from this result[^\n]*:\n/
export function handedFrom(brief: string): { brief: string; from: string; job: string; result: string } | undefined {
  const at = HANDED.exec(brief)
  return at ? { brief: brief.slice(0, at.index), from: at[1]!, job: at[2] ?? '', result: brief.slice(at.index + at[0].length) } : undefined
}
export const handingOn = (task: DelegatedTask, members: readonly TeamMember[]): TeamMember[] => members.filter(m => !!m.then && !!delivered(m) && members.some(next => atWork(next) && next.givenBy?.task === task.id && next.givenBy.part === m.id))
function partLine(m: TeamMember, shared: boolean, cite: (sources: readonly string[]) => string): string {
  const state = atWork(m) ? 'working' : m.state === 'waiting' ? 'asking' : m.state === 'failed' || m.review?.ok === false ? 'failed' : m.handBack?.status ?? 'done'
  const missing = m.handBack && m.want ? Math.max(0, m.want - new Set(m.handBack.items.map(item => item.text.trim())).size) : 0
  const tag = `[${state}${missing ? `, ${missing} missing` : ''}]`
  const body = state === 'working' ? '' : m.handBack ? m.handBack.items.map(item => `${handedText(item)}${cite(item.sources)}`).join('\n') : m.result ? `${m.result}${cite(m.sources ?? [])}` : cite(m.sources ?? [])
  return `- ${m.role}${m.topic && (shared || !body) ? ` (${m.topic})` : ''} ${tag}${m.then && m.state === 'failed' ? ` → ${m.then.who} [not started]` : ''}${body ? `: ${body}` : ''}`
}
function resultCard(task: DelegatedTask): string[] {
  const team = task.team, parts = (team?.members ?? []).filter(m => m.background && m.parentId === null && !(m.state === 'released' && !m.result) && !team?.posted?.includes(m.id))
  const givers = handingOn(task, parts)
  const shown = givers.length ? givers : team?.lateTold ? parts.filter(m => m.late) : parts
  const urls: string[] = []
  const cite = (sources: readonly string[]): string => sources.length ? `[${[...new Set(sources)].map(url => urls.includes(url) ? `${urls.indexOf(url) + 1}` : `${urls.push(url)}:${url}`).join(', ')}]` : ''
  return ['', 'Results:', ...shown.map(m => partLine(m, shown.filter(one => one.role === m.role).length > 1, cite)), '', 'Ask card:', team?.ask ?? task.goal]
}

export function continuationPrompt(task: DelegatedTask, reason: 'limit' | 'restart' | 'answer' | 'approved' | 'verify' | 'report', detail = ''): string {
  const lead = {
    limit: 'Continue the delegated task where the last turn stopped. Do not repeat work already confirmed; re-read the current state first.',
    restart: 'The app restarted while this delegated task was running. Re-observe the current state before acting, do not repeat confirmed effects, and continue the unfinished work.',
    answer: 'The person answered your question. Continue the delegated task with their answer.',
    approved: 'The person decided on the presses you left for them. Where they approved, make exactly that press now; where they declined, leave it. Then finish the unfinished work.',
    report: 'The parts you handed out are back or out of time. Write the one result from what is below: answer first, a table when comparing, each part under its teammate\'s name with links to its sources. A handed-on part\'s last result is the deliverable. Say a part still working will follow, what a partial, failed or empty part is missing, and end with the question of a part asking the person. ' + SOURCE_TITLES_RULE + ' Call no tools.',
    verify: 'Before this task is reported done, check the result against the request below, requirement by requirement. When the person\'s own work guide (in what you remember about them) describes this kind of work, its outputs, terms and rules count as part of the request even if the message left them out. Then reopen each final file and read back each page you changed rather than trusting your earlier answer. Sources you already read in full in this task are still in front of you: do not reread them whole; reread only the part needed to confirm a specific claim. Where this task has a work folder with scripts, write one script that compares the final file to the sources and prints every mismatch, run it, fix only what it lists and run it once more; do not keep adding exploratory checks. Compare names, numbers, dates, counts, formats and limits. Separately audit material factual claims against the original sources and user request, not your own outputs. A request or wish does not establish the current situation or the absence of an existing process; do not strengthen an uncertain status. Remove unsupported claims or clearly mark them as assumptions, proposals or unverified. Fully supplied attachments are already source evidence; partial extraction is not a full read. Correct only mismatches and reread the corrected results; do not redo correct work or press anything new that commits. Finally call report_result_check with requirement checks and a grounding assessment; the host checks the reads itself. Reading a file alone is not a pass. Each status is for the result as you hand it over now: a mismatch you corrected and confirmed is a pass, with the correction named in its basis and in your answer; report fail or unknown honestly only for what is still wrong or unconfirmed after your corrections. A rule of the work guide that has nothing to apply to in this result is not_applicable, not unknown: give that guide line word for word as its requirement. Nothing the request itself asks for can be not_applicable. Set reportUnchanged: true in that call only when you changed nothing and every statement in the result below (numbers, names, dates, counts, status, file links) still holds exactly, so the person needs no new report; when anything in it needs correcting, adding or withdrawing, leave reportUnchanged out and state the correction in your answer. Then briefly describe what was checked or remains unverified, with only the final file links.',
  }[reason]
  return [lead, ...(reason === 'verify' && task.result ? ['The result you produced, which the person has not seen yet. Check this result and correct only what is wrong; do not redo the task:', task.result, ''] : []), ...(reason === 'verify' ? [`Write any script or scratch file you make only to check the result (a comparison, a count, a verification run) inside the ${CHECK_SCRATCH}/ folder of your working folder. Do not name or link those files in your answer: a file there is handed to the person only when your answer names it, and every other file you create and name is handed in as a result.`, 'Derive acceptance checks only from the original requested outcomes and constraints, plus correctness or safety conditions necessary to satisfy them. Do not promote optional inspection methods or extra workflows into new requirements; report unperformed scope limitations separately. Keep each check concise.'] : []), ...(detail ? [detail] : []), ...(reason === 'verify' && task.verificationIssue ? [`Previous check did not pass: ${task.verificationIssue}`] : []), ...(reason === 'report' ? resultCard(task) : ['', 'The delegated task, verbatim:', task.goal])].join('\n')
}

export function cometRecord(tasks: DelegatedTask[], botId: string): { confirmed: number; checked: number } {
  const checked = tasks.filter(task => task.botId === botId && (task.verified === true || task.verificationIssue))
  return { confirmed: checked.filter(task => task.verified === true).length, checked: checked.length }
}
