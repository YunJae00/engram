import { backgroundOpen, delivered, jobPart, logTask, partName, type DelegatedTask, type TeamMember } from './delegated-tasks.js'
import { LOOKUP_ROUND_MS, TAKEN_OFF } from './team-hire-tools.js'

export const PART_REASONS = ['never-started', 'stalled', 'error', 'no-result', 'timed-out', 'stopped'] as const
export type PartReason = typeof PART_REASONS[number]
export type HealReason = PartReason | 'auth' | 'quota'
export type PartKind = 'named' | 'helper'
export type HealMove = 'retry' | 'reassign' | 'fail'
const CLOSED: ReadonlySet<HealReason> = new Set(['auth', 'quota', 'stopped', 'timed-out'])
export function recover(reason: HealReason, attempts: number, timeLeftMs: number, kind: PartKind): HealMove {
  if (CLOSED.has(reason) || timeLeftMs < LOOKUP_ROUND_MS) return 'fail'
  if (attempts <= 1) return 'retry'
  if (attempts === 2 && kind === 'named') return 'reassign'
  return 'fail'
}
export function partFacts(m: TeamMember): string {
  const bits = [...(m.attempts && m.attempts > 1 ? ['retried'] : []), ...(m.givenOver ? [`given to a helper, meant for ${m.givenOver}`] : [])]
  return bits.length ? `; ${bits.join('; ')}` : ''
}
export type PartFate = { as: 'running' | 'asking' | 'found' | 'nothing' } | { as: 'ended'; reason: PartReason }
export type JobState = 'running' | 'reporting' | 'delivered' | 'failed' | 'stopped'
type JobEnd = 'delivered' | 'failed' | 'stopped'

const ENDED: Record<string, JobEnd> = { done: 'delivered', failed: 'failed', stopped: 'stopped' }
const REASON_WORDS: Record<PartReason, string> = { 'never-started': 'it never started', stalled: 'it stalled', error: 'it hit an error', 'no-result': 'it finished empty-handed', 'timed-out': 'it ran out of time', stopped: 'it was stopped' }
const RECENT_JOBS = 3
const RECENT_MS = 24 * 60 * 60 * 1000
const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
const over = (m: TeamMember): boolean => !atWork(m) && m.state !== 'waiting'
const ENDING_MARKS = ['result', 'sources', 'files', 'cards', 'handBack', 'unfinished', 'ended', 'review', 'finishedAt', 'told'] as const
export function backToWork(m: TeamMember, state: 'hired' | 'working'): void {
  for (const mark of ENDING_MARKS) delete m[mark]
  m.state = state
}

const dropped = (m: TeamMember): boolean => m.state === 'released' && (m.review?.note === TAKEN_OFF || (!m.result && !m.unfinished && !m.ended && !m.handBack))
export const jobParts = (task: DelegatedTask): TeamMember[] => (task.team?.members ?? []).filter(m => m.background && jobPart(m) && !dropped(m))

export function partFate(m: TeamMember): PartFate {
  if (atWork(m)) return { as: 'running' }
  if (m.state === 'waiting') return { as: 'asking' }
  if (m.state === 'failed' || m.review?.ok === false) return { as: 'ended', reason: m.ended ?? 'error' }
  if (m.unfinished || (!m.handBack && !delivered(m))) return { as: 'ended', reason: m.ended ?? 'no-result' }
  return { as: m.handBack && (m.handBack.status === 'nothing' || !m.handBack.items.length) ? 'nothing' : 'found' }
}

export function endedTag(m: TeamMember): string | undefined {
  const fate = partFate(m)
  return fate.as === 'ended' ? `ended without a result: ${REASON_WORDS[fate.reason]}; nobody is working on it` : undefined
}
export function unstartedThen(m: TeamMember): string {
  const fate = partFate(m)
  return m.then && fate.as === 'ended' ? ` → ${m.then.who} [not started because the part before it ended without a result: ${REASON_WORDS[fate.reason]}]` : ''
}

export const jobOpen = (task: DelegatedTask): boolean => backgroundOpen(task) || jobParts(task).some(atWork)

export function jobState(task: DelegatedTask): JobState {
  return ENDED[task.state] ?? (jobOpen(task) || !jobParts(task).length ? 'running' : 'reporting')
}

export const resultOwed = (task: DelegatedTask): boolean => !backgroundOpen(task) && jobParts(task).some(m => !m.told && over(m))
export const handedBackYet = (task: DelegatedTask): boolean => jobParts(task).some(m => !m.told && ['found', 'nothing'].includes(partFate(m).as))

export function cardParts(task: DelegatedTask): TeamMember[] {
  const parts = jobParts(task)
  return parts.some(m => m.told) ? parts.filter(m => !m.told) : task.team?.lateTold ? parts.filter(m => m.late) : parts
}

export const toldBy = (task: DelegatedTask): string[] => cardParts(task).filter(over).map(m => m.id)
export function markTold(task: DelegatedTask, ids: readonly string[]): void {
  for (const m of task.team?.members ?? []) if (ids.includes(m.id) && over(m)) m.told = true
}

export function runningFact(task: DelegatedTask): string {
  const open = jobParts(task).filter(m => !over(m))
  if (!open.length) return 'No part is running; nothing more will arrive. Promise no later result; a part that ended without a result gets a row saying so plainly.'
  return `Still running: ${open.map(m => partName(m)).join(', ')}. Each gets its row and one plain sentence that it is coming; its result is posted in this thread when it ends.`
}

export function closeJob(task: DelegatedTask, as: JobEnd, line: string): JobEnd {
  const end = as === 'delivered' && (backgroundOpen(task) || jobParts(task).some(m => !m.told)) ? 'failed' : as
  task.state = end === 'delivered' ? 'done' : end
  logTask(task, end === as ? line : `Failed: closed before its result was written. ${line}`)
  return end
}

export function setAside(task: DelegatedTask, line: string, now = new Date()): boolean {
  if (!jobParts(task).some(m => !m.told)) return false
  for (const m of jobParts(task)) if (m.state === 'waiting') Object.assign(m, { ended: 'stopped', state: 'failed', finishedAt: now.toISOString() })
  delete task.question
  for (const a of task.approvals) if (!a.answer) Object.assign(a, { answer: 'decline', settled: true })
  task.state = 'waiting'
  task.awaitingEmployees = true
  logTask(task, line)
  return true
}

export function jobFacts(tasks: readonly DelegatedTask[], botId: string, now = new Date()): string {
  const jobs = tasks.filter(task => task.botId === botId && jobParts(task).length)
  const live = jobs.filter(task => !ENDED[task.state])
  const ended = jobs.filter(task => ENDED[task.state] && now.getTime() - Date.parse(task.updatedAt) < RECENT_MS).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT_JOBS)
  if (!live.length && !ended.length) return ''
  const line = (task: DelegatedTask): string => `- ${JSON.stringify((task.team?.ask ?? task.goal).split('\n')[0]!.slice(0, 80))} [${jobState(task)}]: ${jobParts(task).map(m => { const fate = partFate(m); return `${partName(m)} [${endedTag(m) ?? fate.as}]` }).join('; ')}`
  return ['Work handed out in this chat, from live state:', ...live.map(line), ...(live.length ? [] : ['Nothing handed out is running now.']), ...ended.map(line)].join('\n')
}
