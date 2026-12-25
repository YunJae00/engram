import { cardParts, friendPartState, handBackText, jobParts, jobRoom, partCause, partFact, partRetry, partRoom, partTag, partView, senderId, shownBrief, type DelegatedTask, type Friend, type OutboxEntry, type TeamMember } from 'core'
import type { RoomJobsDto, RoomPartDto } from '../shared/ipc-types-1.js'
import { partLine, partStep } from './turn-state.js'

export function livePartRooms(tasks: readonly DelegatedTask[]): string[] {
  return [...new Set(tasks.flatMap(task => (task.team?.members ?? []).filter(m => partView(m) === 'running').map(m => m.own ? jobRoom(task) : partRoom(m)?.id).filter((id): id is string => !!id)))]
}

const ENDED = ['done', 'failed', 'stopped']
const asSeenIn = (task: DelegatedTask, m: TeamMember): RoomPartDto['state'] => { const view = partView(m); return m.own && (view === 'done' || view === 'partial') && !m.told && !ENDED.includes(task.state) ? 'running' : view }

const ownWork = (task: DelegatedTask, m: TeamMember, room: string): Pick<RoomPartDto, 'own' | 'receiver'> =>
  m.own && jobRoom(task) === room ? { own: true, receiver: { id: task.botId, name: '' } } : {}

export function ownSteps(tasks: readonly DelegatedTask[]): Record<string, string> {
  return Object.fromEntries(tasks.flatMap(task => (task.team?.members ?? []).flatMap(m => { const step = m.own && partView(m) === 'running' && partLine(`${task.id}/${m.id}`); return step ? [[jobRoom(task), step]] : [] })))
}

export interface FriendAsks { outbox: readonly OutboxEntry[]; friends: readonly Pick<Friend, 'id' | 'name' | 'owner'>[] }

function asked(task: DelegatedTask, m: TeamMember, asks: FriendAsks): Pick<RoomPartDto, 'owner' | 'asked'> {
  if (!m.friend) return {}
  const friend = asks.friends.find(one => one.id === m.friend), entry = asks.outbox.find(one => one.job === task.id && one.part === m.id), view = partView(m)
  const state = view === 'stopped' ? undefined : entry ? friendPartState(entry) : view === 'done' ? 'answered' : undefined
  return { owner: friend?.owner.trim() || friend?.name || '', ...state ? { asked: state } : {} }
}

export function roomJobs(tasks: readonly DelegatedTask[], room: string, asks: FriendAsks = { outbox: [], friends: [] }): RoomJobsDto {
  const jobs = tasks.filter(task => jobRoom(task) === room || (task.team?.members ?? []).some(m => senderId(task, m) === room || partRoom(m)?.id === room))
  const waiting = [...new Set(tasks.filter(task => (task.raisedIn ?? task.room) === room && ['running', 'waiting'].includes(task.state) && (!!task.question || task.approvals.some(card => !card.answer))).map(task => task.botId))]
  const part = (task: DelegatedTask, m: TeamMember): RoomPartDto => {
    const to = partRoom(m), tag = partTag(task, m), text = handBackText(m), state = asSeenIn(task, m), step = state === 'running' ? (m.own ? partLine : partStep)(`${task.id}/${m.id}`) : undefined
    const served = tasks.filter(one => one.from?.job === task.id && one.from.part === m.id && (one.from.attempt ?? 0) === (m.attempts?.length ?? 0))
    const children = served.flatMap(one => cardParts(one).map(child => part(one, child)))
    const steps = [...new Set(served.flatMap(one => one.steps ?? []))], cause = partCause(m)
    const under = m.givenBy?.task === task.id && jobParts(task).some(one => one.id === m.givenBy!.part) ? m.givenBy.part : undefined
    return { id: m.id, brief: shownBrief(m.brief), state, ...(tag.covers ? { covers: tag.covers } : {}), ...(tag.helper ? { helper: tag.helper } : {}), ...(to ? { receiver: to } : {}), ...(text ? { result: text } : {}), ...asked(task, m, asks), ...ownWork(task, m, room), ...(step ? { step } : {}), ...(steps.length ? { steps } : {}), ...(cause ? { cause } : {}), ...(partFact(m).as === 'nothing' ? { nothing: true as const } : {}), ...(partRetry(task, m) ? { retry: true as const } : {}), ...(under ? { under } : {}), ...(children.length ? { children } : {}) }
  }
  return { ...(waiting.length ? { waiting } : {}), jobs: jobs.flatMap(task => {
    const parts = cardParts(task).map(m => part(task, m))
    return parts.length ? [{ id: task.id, parts }] : []
  }) }
}
