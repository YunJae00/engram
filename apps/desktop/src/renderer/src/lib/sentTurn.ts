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
