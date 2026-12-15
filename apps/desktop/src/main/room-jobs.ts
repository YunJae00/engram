import { handBackText, backKey, jobParts, markerAt, partRoom, partView, senderId, type DelegatedTask } from 'core'
import type { RoomJobsDto, RoomPartDto } from '../shared/ipc-types-1.js'

export function livePartRooms(tasks: readonly DelegatedTask[]): string[] {
  return [...new Set(tasks.flatMap(task => (task.team?.members ?? []).filter(m => partView(m) === 'running').map(m => partRoom(m)?.id).filter((id): id is string => !!id)))]
}

export function roomJobs(tasks: readonly DelegatedTask[], room: string): RoomJobsDto {
  const jobs = tasks.filter(task => (task.room ?? task.botId) === room || (task.team?.members ?? []).some(m => senderId(task, m) === room || partRoom(m)?.id === room))
  const waiting = [...new Set(tasks.filter(task => task.room === room && ['running', 'waiting'].includes(task.state) && (!!task.question || task.approvals.some(card => !card.answer))).map(task => task.botId))]
  return { ...(waiting.length ? { waiting } : {}), jobs: jobs.flatMap(task => {
    const parts = jobParts(task).map((m): RoomPartDto => {
      const to = partRoom(m)
      const text = handBackText(m)
      return { id: m.id, state: partView(m), ...(to ? { receiver: to, marker: markerAt(task, m) } : {}), ...(text ? { result: backKey(task.id, m.id) } : {}) }
    })
    return parts.length ? [{ id: task.id, parts }] : []
  }) }
}
