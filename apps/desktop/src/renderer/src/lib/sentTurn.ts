import type { PartCause } from 'core'
import type { StringKey } from '../i18n.js'
import type { RoomJobsDto, RoomPartDto, RoomPartState } from '../../../shared/ipc-types-1.js'
import type { BotMessage, SpeakerWork } from './botThreads.js'
import type { ThreadTranslate } from './threadLang.js'
import { activityLabel } from './pendingStatus.js'
import { isStep } from '../../../shared/bot-state.js'

export interface CardRow { key: string; id: string; who?: { id: string; name: string } | undefined; helper?: number | undefined; owner?: string | undefined; asked?: RoomPartDto['asked']; covers: string; state: RoomPartState; brief: string; depth: number; cause?: PartCause | undefined; retry?: boolean }

type Job = RoomJobsDto['jobs'][number]

export function cardRows(job: Job | undefined): CardRow[] {
  if (!job) return []
  const mine = job.parts.filter(part => !part.own)
  const row = (part: RoomPartDto, depth: number, key: string, kin: readonly RoomPartDto[]): CardRow[] => [
    { key, id: part.id, who: part.receiver, helper: part.helper, owner: part.owner, asked: part.asked, covers: part.covers ?? '', state: part.state, brief: part.brief, depth, cause: part.state === 'failed' ? part.cause ?? 'other' : undefined, retry: !!part.retry && !key.includes('/') },
    ...kin.filter(one => one.under === part.id).flatMap(one => row(one, depth + 1, one.id, kin)),
    ...(part.children ?? []).flatMap(one => row(one, depth + 1, `${key}/${one.id}`, part.children!)),
  ]
  return mine.filter(part => !part.under).flatMap(part => row(part, 0, part.id, mine))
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
  return part?.nothing ? 'request.nothing' : undefined
}

export interface Activity { names: string; label: string }
type Doer = { id: string; name: string; lines: readonly string[]; awaiting?: boolean; part?: boolean }

export function activityOf(t: ThreadTranslate, doers: readonly Doer[]): Activity | null {
  const seen = new Set<string>(), all = doers.filter(one => !seen.has(one.id) && seen.add(one.id)), first = all[0]
  if (!first) return null
  const stepping = (one: Doer): boolean => !one.awaiting && one.lines.some(isStep)
  if (all.length === 1) return { names: first.name, label: stepping(first) ? activityLabel(t, first.lines) : t(first.part ? 'bots.atWork' : 'bots.typingNow') }
  return { names: all.length === 2 ? `${first.name}, ${all[1]!.name}` : t('bots.andOthers', { name: first.name, n: all.length - 1 }), label: t(all.some(one => one.part || stepping(one)) ? 'bots.atWork' : 'bots.typingNow') }
}

export function roomActivity(t: ThreadTranslate, messages: readonly BotMessage[], work: RoomWork, self: { id: string; name: string } | undefined, names: ReadonlyMap<string, string>): Activity | null {
  const named = (id: string, fallback: string): string => names.get(id) || fallback.trim()
  const given = work.jobs.jobs.flatMap(job => job.parts.filter(part => !part.own && !part.owner && part.state === 'running').map(part => ({ job: job.id, part })))
  const mine = given.find(one => one.part.receiver?.id === self?.id)?.part.step
  const lead: Doer[] = self && work.busy ? [{ id: self.id, name: self.name.trim(), lines: [...mine ? [`${mine}: `] : [], ...work.workLines], awaiting: work.awaitingModel }] : []
  const speakers = [...messages.flatMap(one => one.role === 'assistant' && one.by && one.streaming ? [one.by] : []), ...work.makers.map(id => ({ id, name: '' }))].map((by): Doer => ({ id: by.id, name: named(by.id, by.name), lines: work.speakers[by.id]?.lines ?? [], awaiting: !!work.speakers[by.id]?.awaiting }))
  const parts = given.filter(one => messages.some(message => message.sent?.job === one.job)).map(({ job, part }): Doer => ({ id: part.receiver?.id ?? `${job}/${part.id}`, name: part.receiver ? named(part.receiver.id, part.receiver.name) : t('sent.helper', { n: part.helper ?? 1 }), lines: part.step ? [`${part.step}: `] : [], part: true }))
  return activityOf(t, [...lead, ...speakers, ...parts])
}
