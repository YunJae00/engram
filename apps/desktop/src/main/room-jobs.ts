import { handBackText, backKey, jobParts, partView, type DelegatedTask, type TeamMember } from 'core'
import type { RoomJobsDto, RoomPartDto } from '../shared/ipc-types-1.js'
import { FRIEND_ROOM } from '../shared/rooms.js'

const receiver = (m: TeamMember): RoomPartDto['receiver'] => m.friend ? { id: `${FRIEND_ROOM}${m.friend.slice(0, 16)}${m.friendBot ? `-${m.friendBot}` : ''}`, name: m.role } : m.botId ? { id: m.botId, name: m.role } : undefined

const senderRoom = (task: DelegatedTask, m: TeamMember): string => {
  const source = m.givenBy ? task.team?.members.find(one => one.id === m.givenBy!.part) : undefined
  return source?.botId ?? task.botId
}

export function livePartRooms(tasks: readonly DelegatedTask[]): string[] {
  return [...new Set(tasks.flatMap(task => (task.team?.members ?? []).filter(m => m.state === 'hired' || m.state === 'working' || m.state === 'reviewing').map(m => receiver(m)?.id).filter((id): id is string => !!id)))]
}

export function roomJobs(tasks: readonly DelegatedTask[], room: string): RoomJobsDto {
  const jobs = tasks.filter(task => task.botId === room || (task.team?.members ?? []).some(m => senderRoom(task, m) === room || receiver(m)?.id === room))
  return { jobs: jobs.flatMap(task => {
    const parts = jobParts(task).map((m): RoomPartDto => {
      const to = receiver(m)
      const text = handBackText(m)
      return { id: m.id, state: partView(m), ...(to ? { receiver: to } : {}), ...(text ? { result: backKey(task.id, m.id) } : {}) }
    })
    return parts.length ? [{ id: task.id, parts }] : []
  }) }
}
