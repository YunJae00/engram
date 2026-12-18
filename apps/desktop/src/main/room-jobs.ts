import { friendPartState, handBackText, jobParts, partRoom, partView, senderId, shownBrief, type DelegatedTask, type Friend, type OutboxEntry, type TeamMember } from 'core'
import type { RoomJobsDto, RoomPartDto } from '../shared/ipc-types-1.js'

export function livePartRooms(tasks: readonly DelegatedTask[]): string[] {
  return [...new Set(tasks.flatMap(task => (task.team?.members ?? []).filter(m => partView(m) === 'running').map(m => partRoom(m)?.id).filter((id): id is string => !!id)))]
}

const ENDED = ['done', 'failed', 'stopped']
const asSeenIn = (task: DelegatedTask, m: TeamMember, room: string): RoomPartDto['state'] => { const view = partView(m); return (view === 'done' || view === 'partial') && !m.told && !ENDED.includes(task.state) && partRoom(m)?.id !== room ? 'running' : view }

export interface FriendAsks { outbox: readonly OutboxEntry[]; friends: readonly Pick<Friend, 'id' | 'name' | 'owner'>[] }

function asked(task: DelegatedTask, m: TeamMember, asks: FriendAsks): Pick<RoomPartDto, 'owner' | 'asked'> {
  if (!m.friend) return {}
  const friend = asks.friends.find(one => one.id === m.friend), entry = asks.outbox.find(one => one.job === task.id && one.part === m.id), view = partView(m)
  const state = view === 'stopped' ? undefined : entry ? friendPartState(entry) : view === 'done' ? 'answered' : undefined
  return { owner: friend?.owner.trim() || friend?.name || '', ...state ? { asked: state } : {} }
}

export function roomJobs(tasks: readonly DelegatedTask[], room: string, asks: FriendAsks = { outbox: [], friends: [] }): RoomJobsDto {
  const jobs = tasks.filter(task => (task.room ?? task.botId) === room || (task.team?.members ?? []).some(m => senderId(task, m) === room || partRoom(m)?.id === room))
  const waiting = [...new Set(tasks.filter(task => task.room === room && ['running', 'waiting'].includes(task.state) && (!!task.question || task.approvals.some(card => !card.answer))).map(task => task.botId))]
  return { ...(waiting.length ? { waiting } : {}), jobs: jobs.flatMap(task => {
    const parts = jobParts(task).map((m): RoomPartDto => {
      const to = partRoom(m)
      const text = handBackText(m)
      return { id: m.id, brief: shownBrief(m.brief), state: asSeenIn(task, m, room), ...(to ? { receiver: to } : {}), ...(text ? { result: text } : {}), ...asked(task, m, asks) }
    })
    return parts.length ? [{ id: task.id, parts }] : []
  }) }
}
