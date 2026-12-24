import type { SentMark } from 'core'
import type { RoomJobsDto, RoomPartDto, RoomPartState } from '../../../shared/ipc-types-1.js'
import type { SpeakerWork } from './botThreads.js'

export interface CardRow { key: string; id: string; who?: { id: string; name: string } | undefined; helper?: number | undefined; owner?: string | undefined; asked?: RoomPartDto['asked']; covers: string; state: RoomPartState; step?: string | undefined; brief: string; depth: number }

type Job = RoomJobsDto['jobs'][number]

export function cardRows(marks: readonly SentMark[], job: Job | undefined): CardRow[] {
  if (!job) {
    let helper = 0
    return marks.flatMap((mark): CardRow[] => mark.to ? [{ key: mark.to.id, id: mark.to.id, who: mark.to, covers: '', state: mark.state, brief: '', depth: 0 }] : Array.from({ length: mark.helpers ?? mark.parts.length }, () => ({ key: `helper-${++helper}`, id: '', helper, covers: '', state: mark.state, brief: '', depth: 0 })))
  }
  const mine = job.parts.filter(part => !part.own)
  let helper = 0
  const row = (part: RoomPartDto, depth: number, key: string, kin: readonly RoomPartDto[]): CardRow[] => [
    { key, id: part.id, who: part.receiver, ...part.receiver ? {} : { helper: ++helper }, owner: part.owner, asked: part.asked, covers: part.covers ?? '', state: part.state, step: part.step, brief: part.brief, depth },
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

export function partNote(message: Parameters<typeof partOf>[0], jobs: RoomJobsDto): 'inbox.queuedBot' | 'inbox.stopped' | 'sent.noResult' | undefined {
  const part = partOf(message, jobs)
  if (!part) return undefined
  if (part.state === 'queued') return 'inbox.queuedBot'
  if (part.state === 'stopped') return 'inbox.stopped'
  return part.state === 'running' || part.state === 'waiting' || part.result ? undefined : 'sent.noResult'
}
