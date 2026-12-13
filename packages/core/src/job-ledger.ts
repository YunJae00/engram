import { backgroundOpen, delivered, endOpenMembers, jobPart, logTask, type DelegatedTask, type TeamMember } from './delegated-tasks.js'
import { LOOKUP_ROUND_MS, TAKEN_OFF } from './team-hire-tools.js'
import { scriptLanguage } from './task-proposal.js'
import { helperActor } from './locale/actor.js'

export const PART_REASONS = ['never-started', 'stalled', 'error', 'no-result', 'timed-out', 'stopped', 'unknown'] as const
export type PartReason = typeof PART_REASONS[number]
export const TASK_END_REASONS = ['done', 'failed', 'stopped', 'token-cap', 'turn-cap', 'auth', 'quota', 'never-started', 'stalled', 'error', 'no-result', 'timed-out', 'empty-closing-call', 'closing-call-failed', 'unknown'] as const
export type TaskEndReason = typeof TASK_END_REASONS[number]
export type HealReason = PartReason | 'auth' | 'quota'
export type PartKind = 'named' | 'helper'
export type HealMove = 'retry' | 'reassign' | 'fail'
const CLOSED: ReadonlySet<HealReason> = new Set(['auth', 'quota', 'stopped', 'timed-out'])
export function recover(reason: HealReason, attempts: number, left: number, kind: PartKind): HealMove {
  if (CLOSED.has(reason) || left < LOOKUP_ROUND_MS) return 'fail'
  if (attempts <= 1) return 'retry'
  return attempts === 2 && kind === 'named' ? 'reassign' : 'fail'
}
export const slotNamed = (m: TeamMember): boolean => !!m.botId || !!m.givenOver
export const partActor = (m: TeamMember, korean = false): string => m.botId || m.friend ? m.role : helperActor(korean)
export type PartAttribution = { attempts: { who: string; outcome: string }[]; actors: string[]; facts: string }
export function partAttribution(m: TeamMember, endCause?: TaskEndReason): PartAttribution {
  const actor = m.botId || m.friend ? m.role : 'helper'
  const earlier = (m.misses ?? []).map(outcome => ({ who: m.givenOver ?? actor, outcome }))
  const fate = partFate(m)
  const active = fate.as === 'running' || fate.as === 'asking'
  const stoppedActive = active && endCause === 'stopped'
  const showAttempts = !!(m.misses?.length || m.givenOver || !m.botId || stoppedActive)
  const facts = (attempts: PartAttribution['attempts'], show: boolean): string => attempts.length && show ? `; attempts: ${attempts.map((one, at) => `${at + 1}. ${one.who === 'helper' ? 'unnamed bot' : one.who}: ${one.outcome}`).join('; ')}` : ''
  if (active && !stoppedActive) return { attempts: earlier, actors: [...new Set(earlier.map(one => one.who))], facts: facts(earlier, showAttempts) }
  const outcome = stoppedActive ? 'stopped' : fate.as === 'ended' ? fate.reason : fate.as === 'nothing' ? 'no-result' : 'result'
  const attempts = [...earlier, { who: actor, outcome }]
  return { attempts, actors: [...new Set(attempts.map(one => one.who))], facts: facts(attempts, showAttempts && (!!m.botId || outcome !== 'result' || !!m.givenOver || !!m.misses?.length)) }
}
export const attemptLedger = (m: TeamMember): PartAttribution['attempts'] => partAttribution(m).attempts
export const partFacts = (m: TeamMember, endCause?: TaskEndReason): string => partAttribution(m, endCause).facts
export type PartFate = { as: 'running' | 'asking' | 'found' | 'nothing' } | { as: 'ended'; reason: PartReason }
export type JobState = 'running' | 'reporting' | 'delivered' | 'failed' | 'stopped'
type JobEnd = 'delivered' | 'failed' | 'stopped'

const ENDED: Record<string, JobEnd> = { done: 'delivered', failed: 'failed', stopped: 'stopped' }
const REASON_WORDS: Record<PartReason, string> = { 'never-started': 'it never started', stalled: 'it stalled', error: 'it hit an error', 'no-result': 'it finished empty-handed', 'timed-out': 'it ran out of time', stopped: 'it was stopped', unknown: 'its cause was not recorded' }
const RECENT_JOBS = 3
const RECENT_MS = 24 * 60 * 60 * 1000
const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
const over = (m: TeamMember): boolean => !atWork(m) && m.state !== 'waiting'
const ENDING_MARKS = ['result', 'sources', 'files', 'cards', 'handBack', 'unfinished', 'ended', 'review', 'finishedAt', 'told'] as const
export function backToWork(task: DelegatedTask, m: TeamMember, state: 'hired' | 'working'): void {
  for (const mark of ENDING_MARKS) delete m[mark]
  m.state = state
  if (!ENDED[task.state]) return
  if (task.state === 'done') markTold(task, jobParts(task).filter(one => one !== m).map(one => one.id))
  task.state = 'waiting'
  delete task.endReason
  delete task.closingFailure
  delete task.closingDraft
  task.awaitingEmployees = true
  delete task.finishedAt
}

const dropped = (m: TeamMember): boolean => m.state === 'released' && (m.review?.note === TAKEN_OFF || (!m.result && !m.unfinished && !m.ended && !m.handBack))
export const jobParts = (task: DelegatedTask): TeamMember[] => (task.team?.members ?? []).filter(m => m.background && jobPart(m) && !dropped(m))

export type PartViewState = 'running' | 'done' | 'partial' | 'failed' | 'waiting' | 'stopped'

export function partView(m: TeamMember, taskState?: DelegatedTask['state']): PartViewState {
  if (m.ended === 'stopped' || taskState === 'stopped' && (atWork(m) || m.state === 'waiting' || m.state === 'reviewing')) return 'stopped'
  if (atWork(m) || m.state === 'reviewing') return 'running'
  if (m.state === 'waiting') return 'waiting'
  if (m.state === 'failed' || m.unfinished || m.review?.ok === false || (!m.handBack && !delivered(m))) return 'failed'
  return m.handBack && (m.handBack.status !== 'done' || (m.want ?? 0) > m.handBack.items.length) ? 'partial' : 'done'
}

export function partFate(m: TeamMember): PartFate {
  if (atWork(m)) return { as: 'running' }
  if (m.state === 'waiting') return { as: 'asking' }
  if (m.state === 'failed' || m.review?.ok === false) return { as: 'ended', reason: m.ended ?? 'unknown' }
  if (m.unfinished || (!m.handBack && !delivered(m))) {
    if (m.ended) return { as: 'ended', reason: m.ended }
    return { as: 'ended', reason: 'no-result' }
  }
  return { as: m.handBack && (m.handBack.status === 'nothing' || !m.handBack.items.length) ? 'nothing' : 'found' }
}

export function endedTag(m: TeamMember): string | undefined {
  const fate = partFate(m)
  return fate.as === 'ended' ? `ended without a result: ${REASON_WORDS[fate.reason]}; nobody is working on it` : undefined
}
export const handsOn = (m: TeamMember): boolean => partFate(m).as === 'found'
export function unstartedThen(m: TeamMember): string {
  const fate = partFate(m)
  const why = fate.as === 'ended' ? REASON_WORDS[fate.reason] : fate.as === 'nothing' ? 'it found nothing' : undefined
  return m.then && why ? ` → ${m.then.who} [not started because the part before it ended without a result: ${why}]` : ''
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
  const parts = jobParts(task), names = (as: PartFate['as']): string => parts.filter(m => partFate(m).as === as).map(m => `${partActor(m, scriptLanguage(task.goal) === 'Korean')}${m.topic ? ` (${m.topic})` : ''}`).join(', ')
  const running = names('running'), asking = names('asking')
  const asked = asking ? ` Not running, waiting on the person's answer: ${asking}. Its row says what it needs from them; nothing from it comes until they answer.` : ''
  if (running) return `Still running: ${running}. Each gets its row and one plain sentence that it is coming; its result is posted in this thread when it ends.${asked}`
  return `No part is running; nothing more will arrive${asking ? ' by itself' : ''}. Promise no later result; a part that ended without a result gets a row saying so plainly.${asked}`
}

export function closeJob(task: DelegatedTask, as: JobEnd, line: string): JobEnd {
  const end = as === 'delivered' && (backgroundOpen(task) || jobParts(task).some(m => !m.told)) ? 'failed' : as
  if (end === 'stopped') {
    delete task.question
    delete task.awaitingEmployees
    task.endReason = 'stopped'
    for (const approval of task.approvals) if (!approval.answer) Object.assign(approval, { answer: 'decline', settled: true })
  }
  task.state = end === 'delivered' ? 'done' : end
  task.endReason ??= end === 'delivered' ? 'done' : end === 'stopped' ? 'stopped' : jobParts(task).map(partFate).map(fate => fate.as === 'ended' ? fate.reason : fate.as === 'nothing' ? 'no-result' : undefined).find(Boolean) ?? 'failed'
  logTask(task, end === as ? line : `Failed: closed before its result was written. ${line}`)
  return end
}

export function setAside(task: DelegatedTask, line: string, now = new Date()): boolean {
  if (!jobParts(task).some(m => !m.told)) return false
  endOpenMembers(jobParts(task), now.toISOString(), 'unknown', ['waiting'], 'failed')
  delete task.question
  for (const a of task.approvals) if (!a.answer) Object.assign(a, { answer: 'decline', settled: true })
  task.state = 'waiting'
  task.awaitingEmployees = true
  logTask(task, line)
  return true
}

export function jobFacts(tasks: readonly DelegatedTask[], botId: string, now = new Date()): string {
  const jobs = tasks.filter(task => task.botId === botId && (task.team?.members.some(m => m.background && jobPart(m)) ?? false))
  const live = jobs.filter(task => !ENDED[task.state])
  const ended = jobs.filter(task => ENDED[task.state] && now.getTime() - Date.parse(task.updatedAt) < RECENT_MS).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT_JOBS)
  const line = (task: DelegatedTask): string => {
    const parts = ENDED[task.state] ? task.team?.members.filter(m => m.background && jobPart(m) && m.review?.note !== TAKEN_OFF) ?? [] : jobParts(task)
    const status = task.state === 'stopped' && !parts.some(m => m.told) ? `stopped without a result delivered; ${NOBODY}` : JOB_WORDS[jobState(task)]
    return `- ${JSON.stringify((task.team?.ask ?? task.goal).split('\n')[0]!.slice(0, 80))} [${status}]: ${parts.map(m => `${partActor(m, scriptLanguage(task.goal) === 'Korean')} [${task.state === 'stopped' && partView(m, task.state) === 'stopped' ? 'stopped; no result delivered' : fateTag(m)}]${partFacts(m, task.endReason)}`).join('; ')}${task.state === 'done' && task.result?.trim() ? `; delivered answer: ${JSON.stringify(task.result.trim().slice(0, 300))}` : ''}`
  }
  return ['Work handed out in this chat, from live state:', ...live.map(line), ...(live.length ? [] : ['Nothing handed out is running now.']), ...ended.map(line)].join('\n')
}
