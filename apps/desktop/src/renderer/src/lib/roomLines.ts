import type { ListRow, RoomEvent } from 'core'
import type { BotMessage } from './botThreads.js'
import type { ThreadTranslate } from './threadLang.js'

export const eventLine = (event: RoomEvent, tt: ThreadTranslate): string => event.kind === 'renamed' ? tt('group.renamed', { name: event.name }) : tt(event.kind === 'joined' ? 'group.joined' : 'group.left', { name: event.who.name })

export function lateReply(messages: readonly BotMessage[], index: number): boolean {
  const reply = messages[index]
  if (reply?.role !== 'assistant' || !reply.by || !reply.turn || reply.streaming) return false
  const asked = messages.findIndex(one => one.role === 'user' && !one.by && one.turn === reply.turn)
  return asked >= 0 && messages.slice(asked + 1, index).some(one => one.role === 'user' && !one.by && !one.aside)
}

export const nameList = (ids: readonly string[], names: ReadonlyMap<string, string>): string => ids.map(id => names.get(id) ?? '').filter(Boolean).join(', ')

export const seatsOf = (row: ListRow | undefined): string[] => row?.members ?? []
