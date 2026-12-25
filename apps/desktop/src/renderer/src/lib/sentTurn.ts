import type { PartCause, SentMark } from 'core'
import type { StringKey } from '../i18n.js'
import type { RoomJobsDto, RoomPartDto, RoomPartState } from '../../../shared/ipc-types-1.js'
import type { SpeakerWork } from './botThreads.js'

export interface CardRow { key: string; id: string; who?: { id: string; name: string } | undefined; helper?: number | undefined; owner?: string | undefined; asked?: RoomPartDto['asked']; covers: string; state: RoomPartState; step?: string | undefined; brief: string; depth: number; cause?: PartCause | undefined; retry?: boolean }

type Job = RoomJobsDto['jobs'][number]

export function cardRows(marks: readonly SentMark[], job: Job | undefined): CardRow[] {
  if (!job) {
    let helper = 0
    return marks.flatMap((mark): CardRow[] => mark.to ? [{ key: mark.to.id, id: mark.to.id, who: mark.to, covers: '', state: mark.state, brief: '', depth: 0 }] : Array.from({ length: mark.helpers ?? mark.parts.length }, () => ({ key: `helper-${++helper}`, id: '', helper, covers: '', state: mark.state, brief: '', depth: 0 })))
  }
  const mine = job.parts.filter(part => !part.own)
  let helper = 0
  const row = (part: RoomPartDto, depth: number, key: string, kin: readonly RoomPartDto[]): CardRow[] => [
    { key, id: part.id, who: part.receiver, ...part.receiver ? {} : { helper: ++helper }, owner: part.owner, asked: part.asked, covers: part.covers ?? '', state: part.state, step: part.step, brief: part.brief, depth, cause: part.state === 'failed' ? part.cause ?? 'other' : undefined, retry: !!part.retry && !key.includes('/') },
    ...kin.filter(one => one.under === part.id).flatMap(one => row(one, depth + 1, one.id, kin)),
    ...(part.children ?? []).flatMap(one => row(one, depth + 1, `${key}/${one.id}`, part.children!)),
  ]
  return mine.filter(part => !part.under).flatMap(part => row(part, 0, part.id, mine))
}

const ENDED: readonly RoomPartState[] = ['done', 'partial', 'failed', 'stopped']
export function cardHead(rows: readonly CardRow[]): { n: number; done: number } | undefined {
  const own = rows.filter(row => !row.key.includes('/'))
  return own.length > 1 ? { n: own.length, done: own.filter(row => ENDED.includes(row.state)).length } : undefined
}

export const runsIn = (jobs: RoomJobsDto, room: string): boolean => jobs.jobs.some(job => job.parts.some(part => part.receiver?.id === room && !part.own && part.state === 'running'))

export const ownWork = (jobs: RoomJobsDto): RoomPartDto[] => jobs.jobs.flatMap(job => job.parts.filter(part => part.own && part.state === 'running'))

export type RoomWork = { busy: boolean; workLines: string[]; awaitingModel: boolean; speakers: Readonly<Record<string, SpeakerWork>>; jobs: RoomJobsDto; makers: readonly string[] }

export const roomWork = (thread: { busy: boolean; workLines: string[]; awaitingModel?: boolean | undefined; speakers?: Readonly<Record<string, SpeakerWork>> | undefined; stopped?: boolean | undefined }, jobs: RoomJobsDto, room: string): RoomWork => {
  const own = thread.stopped ? [] : ownWork(jobs), makers = [...new Set(own.map(part => part.receiver!.id))]
  const steps = (id: string): string[] => own.flatMap(part => part.receiver!.id === id && part.step ? [part.step] : [])
  const speakers = { ...thread.speakers }
  for (const id of makers) if (id !== room) speakers[id] = { lines: [...steps(id), ...speakers[id]?.lines ?? []], awaiting: !!speakers[id]?.awaiting }
  return { busy: thread.busy || runsIn(jobs, room) || makers.includes(room), workLines: [...steps(room), ...thread.workLines], awaitingModel: thread.busy && !!thread.awaitingModel, speakers, jobs, makers }
}

export const partOf = (message: { role: string; job?: string | undefined; part?: string | undefined; by?: unknown }, jobs: RoomJobsDto): RoomPartDto | undefined =>
  message.role === 'user' && message.by && message.job && message.part ? jobs.jobs.find(job => job.id === message.job)?.parts.find(one => one.id === message.part) : undefined

export function partNote(message: Parameters<typeof partOf>[0], jobs: RoomJobsDto): 'inbox.queuedBot' | 'inbox.stopped' | undefined {
  const part = partOf(message, jobs)
  return part?.state === 'queued' ? 'inbox.queuedBot' : part?.state === 'stopped' ? 'inbox.stopped' : undefined
}

export const CAUSE_KEY: Record<PartCause, StringKey> = { 'page-tool': 'cause.pageTool', 'sign-in': 'cause.signIn', 'usage-limit': 'cause.usageLimit', offline: 'cause.offline', 'timed-out': 'cause.timedOut', stopped: 'inbox.stopped', other: 'cause.other' }
export function partEnd(part: RoomPartDto | undefined): StringKey | undefined {
  if (part?.state === 'failed') return CAUSE_KEY[part.cause ?? 'other']
  if (part?.nothing) return 'request.nothing'
  return part?.state === 'partial' ? 'sent.partial' : part?.state === 'done' ? 'request.done' : undefined
}
