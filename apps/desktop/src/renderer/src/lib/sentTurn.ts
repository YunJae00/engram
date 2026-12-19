import type { SentMark } from 'core'
import type { RoomJobsDto, RoomPartDto, RoomPartState } from '../../../shared/ipc-types-1.js'
import type { SpeakerWork } from './botThreads.js'

const fold = (states: readonly RoomPartState[]): RoomPartState => states.some(one => one === 'running') ? 'running' : states.some(one => one === 'queued') ? 'queued' : states.some(one => one === 'waiting') ? 'waiting' : states.some(one => one === 'failed') ? 'failed' : states.some(one => one === 'stopped') ? 'stopped' : states.some(one => one === 'partial') ? 'partial' : 'done'

export function markerState(mark: SentMark, jobs: RoomJobsDto): RoomPartState {
  const job = jobs.jobs.find(one => one.id === mark.job)
  if (!job) return mark.state
  const parts = job.parts.filter(part => mark.parts.includes(part.id))
  return parts.length ? fold(parts.map(part => part.state)) : mark.state
}

export const runsIn = (jobs: RoomJobsDto, room: string): boolean => jobs.jobs.some(job => job.parts.some(part => part.receiver?.id === room && part.state === 'running'))

export type RoomWork = { busy: boolean; workLines: string[]; awaitingModel: boolean; speakers: Readonly<Record<string, SpeakerWork>>; jobs: RoomJobsDto }

export const roomWork = (thread: { busy: boolean; workLines: string[]; awaitingModel?: boolean | undefined; speakers?: Readonly<Record<string, SpeakerWork>> | undefined }, jobs: RoomJobsDto, room: string): RoomWork => ({ busy: thread.busy || runsIn(jobs, room), workLines: thread.workLines, awaitingModel: !!thread.awaitingModel, speakers: thread.speakers ?? {}, jobs })

export const partOf = (message: { role: string; job?: string | undefined; part?: string | undefined; by?: unknown }, jobs: RoomJobsDto): RoomPartDto | undefined =>
  message.role === 'user' && message.by && message.job && message.part ? jobs.jobs.find(job => job.id === message.job)?.parts.find(one => one.id === message.part) : undefined

export function partNote(message: Parameters<typeof partOf>[0], jobs: RoomJobsDto): 'inbox.queuedBot' | 'inbox.stopped' | 'sent.noResult' | undefined {
  const part = partOf(message, jobs)
  if (!part) return undefined
  if (part.state === 'queued') return 'inbox.queuedBot'
  if (part.state === 'stopped') return 'inbox.stopped'
  return part.state === 'running' || part.state === 'waiting' || part.result ? undefined : 'sent.noResult'
}
