import type { EngramEvent } from '../shared/types.js'

export type WaitingEvent = Extract<EngramEvent, { type: 'routine:step' | 'routine:wall' | 'routine:submit' | 'press:ask' }>

const held = new Map<string, WaitingEvent>()

export function holdWaiting(event: EngramEvent): void {
  if (event.type !== 'routine:step' && event.type !== 'routine:wall' && event.type !== 'routine:submit' && event.type !== 'press:ask') return
  const key = `${event.type}:${event.type === 'press:ask' ? event.channel : event.routineId}`
  held.delete(key)
  held.set(key, event)
}

export function stillWaiting(open: (event: WaitingEvent) => boolean): WaitingEvent[] {
  for (const [key, event] of held) if (!open(event)) held.delete(key)
  return [...held.values()]
}
