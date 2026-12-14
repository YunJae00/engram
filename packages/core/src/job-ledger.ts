import { backgroundOpen, delivered, jobPart, logTask, partName, type DelegatedTask, type TeamMember } from './delegated-tasks.js'
import { TAKEN_OFF } from './team-hire-tools.js'
import { withoutSecrets } from './secrets.js'

export const PART_REASONS = ['never-started', 'stalled', 'error', 'no-result', 'timed-out', 'stopped'] as const
export type PartReason = typeof PART_REASONS[number]
export type PartFate = { as: 'running' | 'asking' | 'found' | 'nothing' } | { as: 'ended'; reason: PartReason }
export type JobState = 'running' | 'reporting' | 'delivered' | 'failed' | 'stopped'
type JobEnd = 'delivered' | 'failed' | 'stopped'

type Close = NonNullable<DelegatedTask['close']>
export type JobEvent =
  | { type: 'state'; state: 'queued' | 'running' | 'waiting' }
  | { type: 'close-needed'; key: string; covers: string[] }
  | { type: 'drafting' }
  | { type: 'draft-ready'; draft: string; said?: string; fixedKind?: Close['fixedKind']; files?: Close['files']; asked?: string; final?: boolean }
  | { type: 'delivered' }
  | { type: 'stop' }
  | { type: 'terminal'; state: 'done' | 'failed' }

export function transitionJob(task: DelegatedTask, event: JobEvent): DelegatedTask {
  const next = { ...task, ...(task.close ? { close: { ...task.close } } : {}) }
  const close = next.close
  if (event.type === 'stop') {
    if (next.state === 'stopped') return next
    next.state = 'stopped'
    if (close && close.phase !== 'delivered') close.phase = 'stopped'
  } else if (next.state === 'stopped') return next
  else if (event.type === 'state') {
    if (close?.phase !== 'ready') next.state = event.state
  } else if (event.type === 'close-needed') {
    if (!close || close.phase === 'delivered' && close.key !== event.key) next.close = { key: event.key, covers: event.covers, phase: 'needed', calls: 0 }
  } else if (event.type === 'drafting') {
    if (close?.phase === 'needed') { close.phase = 'drafting'; close.calls++ }
    else if (close?.phase === 'drafting') close.calls++
  } else if (event.type === 'draft-ready') {
    if (close?.phase === 'drafting') { close.draft = withoutSecrets(event.draft, `${next.goal}\n${event.said ?? ''}`); close.fixedKind = event.fixedKind; close.files = event.files; close.asked = event.asked; close.final = event.final; close.phase = 'ready' }
  } else if (event.type === 'delivered') {
    if (close?.phase === 'ready') close.phase = 'delivered'
  } else if (event.type === 'terminal' && close?.phase === 'delivered') next.state = event.state
  return next
}

const ENDED: Record<string, JobEnd> = { done: 'delivered', failed: 'failed', stopped: 'stopped' }
const REASON_WORDS: Record<PartReason, string> = { 'never-started': 'it never started', stalled: 'it stalled', error: 'it hit an error', 'no-result': 'it finished empty-handed', 'timed-out': 'it ran out of time', stopped: 'it was stopped' }
const RECENT_JOBS = 3
const RECENT_MS = 24 * 60 * 60 * 1000
const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
const over = (m: TeamMember): boolean => !atWork(m) && m.state !== 'waiting'
const ENDING_MARKS = ['result', 'sources', 'files', 'cards', 'handBack', 'unfinished', 'ended', 'review', 'finishedAt', 'told'] as const
export function backToWork(task: DelegatedTask, m: TeamMember, state: 'hired' | 'working'): void {
  if (task.state === 'stopped') return
  for (const mark of ENDING_MARKS) delete m[mark]
  m.state = state
  if (!ENDED[task.state]) return
  if (task.state === 'done') markTold(task, jobParts(task).filter(one => one !== m).map(one => one.id))
  Object.assign(task, transitionJob(task, { type: 'state', state: 'waiting' }))
  task.awaitingEmployees = true
  delete task.finishedAt
}

const dropped = (m: TeamMember): boolean => m.state === 'released' && (m.review?.note === TAKEN_OFF || (!m.result && !m.unfinished && !m.ended && !m.handBack))
export const jobParts = (task: DelegatedTask): TeamMember[] => (task.team?.members ?? []).filter(m => m.background && jobPart(m) && !dropped(m))
export const jobDeadline = (task: DelegatedTask): number => Date.parse(task.createdAt) + (jobParts(task).some(member => member.then) ? 45_000 : jobParts(task).length ? 35_000 : 60_000)
export const jobDue = (task: DelegatedTask): number => task.dueAt ? Date.parse(task.dueAt) : Infinity

export type PartViewState = 'running' | 'done' | 'partial' | 'failed' | 'waiting'

export function partView(m: TeamMember): PartViewState {
  if (atWork(m) || m.state === 'reviewing') return 'running'
  if (m.state === 'waiting') return 'waiting'
  if (m.state === 'failed' || m.unfinished || m.review?.ok === false || (!m.handBack && !delivered(m))) return 'failed'
  return m.handBack && (m.handBack.status !== 'done' || (m.want ?? 0) > m.handBack.items.length) ? 'partial' : 'done'
}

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

const NOBODY = 'nobody is working on it'
export function fateTag(m: TeamMember): string {
  const fate = partFate(m)
  if (fate.as === 'ended') return endedTag(m)!
  return { running: 'still working', asking: 'waiting on the person', nothing: `found nothing; ${NOBODY}`, found: m.handBack?.status === 'partial' ? `ended with part of what was asked; ${NOBODY}` : 'done' }[fate.as]
}
const JOB_WORDS: Record<JobState, string> = { running: 'still running', reporting: 'every part has ended; its one result is being written', delivered: `finished, its result is already in this chat; ${NOBODY}`, failed: `ended without its result; ${NOBODY}`, stopped: `stopped; ${NOBODY}` }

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
  const parts = jobParts(task), names = (as: PartFate['as']): string => parts.filter(m => partFate(m).as === as).map(m => partName(m)).join(', ')
  const running = names('running'), asking = names('asking')
  const asked = asking ? ` Not running, waiting on the person's answer: ${asking}. Its row says what it needs from them; nothing from it comes until they answer.` : ''
  if (running) return `Still running: ${running}. Each gets its row and one plain sentence that it is coming; its result is posted in this thread when it ends.${asked}`
  return `No part is running; nothing more will arrive${asking ? ' by itself' : ''}. Promise no later result; a part that ended without a result gets a row saying so plainly.${asked}`
}

export function closeJob(task: DelegatedTask, as: JobEnd, line: string): JobEnd {
  const end = as === 'delivered' && (backgroundOpen(task) || jobParts(task).some(m => !m.told)) ? 'failed' : as
  if (end === 'stopped') Object.assign(task, transitionJob(task, { type: 'stop' }))
  else if (task.close?.phase === 'delivered') Object.assign(task, transitionJob(task, { type: 'terminal', state: end === 'delivered' ? 'done' : 'failed' }))
  else Object.assign(task, transitionJob(task, { type: 'state', state: 'waiting' }))
  logTask(task, line)
  return end
}

export function setAside(task: DelegatedTask, line: string, now = new Date()): boolean {
  if (!jobParts(task).some(m => !m.told)) return false
  for (const m of jobParts(task)) if (m.state === 'waiting') Object.assign(m, { ended: 'stopped', state: 'failed', finishedAt: now.toISOString() })
  delete task.question
  for (const a of task.approvals) if (!a.answer) Object.assign(a, { answer: 'decline', settled: true })
  Object.assign(task, transitionJob(task, { type: 'state', state: 'waiting' }))
  task.awaitingEmployees = true
  logTask(task, line)
  return true
}

export function jobFacts(tasks: readonly DelegatedTask[], botId: string, now = new Date()): string {
  const jobs = tasks.filter(task => task.botId === botId && jobParts(task).length)
  const live = jobs.filter(task => !ENDED[task.state])
  const ended = jobs.filter(task => ENDED[task.state] && now.getTime() - Date.parse(task.updatedAt) < RECENT_MS).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT_JOBS)
  const line = (task: DelegatedTask): string => `- ${JSON.stringify((task.team?.ask ?? task.goal).split('\n')[0]!.slice(0, 80))} [${JOB_WORDS[jobState(task)]}]: ${jobParts(task).map(m => `${partName(m)} [${fateTag(m)}]`).join('; ')}`
  return ['Work handed out in this chat, from live state:', ...live.map(line), ...(live.length ? [] : ['Nothing handed out is running now.']), ...ended.map(line)].join('\n')
}
