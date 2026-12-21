import type { EngramEvent } from '../../../shared/types.js'

export const spoken = (event: EngramEvent, room: string): string =>
  event.type === 'speech' && event.room === room && event.final ? event.text.trim() : ''
