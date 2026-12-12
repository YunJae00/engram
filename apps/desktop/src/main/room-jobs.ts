import { handBackText, backKey, jobPart, jobParts, partRoom, partView, senderId, type DelegatedTask } from 'core'
import type { RoomJobsDto, RoomPartDto } from '../shared/ipc-types-1.js'

export function livePartRooms(tasks: readonly DelegatedTask[]): string[] {
  return [...new Set(tasks.flatMap(task => (task.team?.members ?? []).filter(m => partView(m, task.state) === 'running').map(m => partRoom(m)?.id).filter((id): id is string => !!id)))]
}

export function roomJobs(tasks: readonly DelegatedTask[], room: string): RoomJobsDto {
  const jobs = tasks.filter(task => task.botId === room || (task.team?.members ?? []).some(m => senderId(task, m) === room || partRoom(m)?.id === room))
  return { jobs: jobs.flatMap(task => {
    const parts = (task.state === 'stopped' ? (task.team?.members ?? []).filter(m => m.background && jobPart(m)) : jobParts(task)).map((m): RoomPartDto => {
      const to = partRoom(m)
      const text = handBackText(m)
      return { id: m.id, state: partView(m, task.state), ...(to ? { receiver: to } : {}), ...(text ? { result: backKey(task.id, m.id) } : {}) }
    })
    return parts.length ? [{ id: task.id, parts }] : []
  }) }
}
