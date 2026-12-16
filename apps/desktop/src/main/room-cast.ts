import type { EngramEvent, TurnSpeaker } from '../shared/types.js'
import { broadcast } from './engine-health.js'
import type { TaskTurn } from './task-runner.js'

export type RoomShown = { room: string; by: TurnSpeaker }

export const roomCast = (channel: string, shown: () => RoomShown | undefined) => (event: EngramEvent): void => {
  const to = shown()
  if (!to || !('channel' in event) || event.channel !== channel || (event.type !== 'chat:token' && event.type !== 'chat:first' && event.type !== 'bot:step')) return broadcast(event)
  broadcast(event.type === 'bot:step' ? { ...event, channel: to.room } : { ...event, channel: to.room, by: to.by })
}

export const withContext = (turn: TaskTurn, note: string): TaskTurn => Object.defineProperties<TaskTurn>({}, { ...Object.getOwnPropertyDescriptors(turn), context: { get: () => [note, turn.context].filter(Boolean).join('\n\n'), enumerable: true } })
