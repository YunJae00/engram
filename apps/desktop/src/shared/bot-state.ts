import { placeOf } from './place.js'
export const BOT_STATES = ['idle', 'thinking', 'working', 'waiting', 'blocked', 'done'] as const
export type BotState = typeof BOT_STATES[number]

export interface BotStateInput {
  working?: boolean | undefined
  waiting?: boolean | undefined
  failed?: boolean | undefined
  unread?: number | undefined
  step?: string | undefined
}

export const isStep = (line: string): boolean => !/^\s*<- /.test(line)

export const botState = (bot: BotStateInput): BotState =>
  bot.waiting ? 'waiting'
    : bot.working ? bot.step ? 'working' : 'thinking'
      : bot.failed ? 'blocked'
        : bot.unread ? 'done'
          : 'idle'

export const onScreen = (lanes: readonly string[], botId: string, room?: string): boolean =>
  lanes.some(lane => { const at = placeOf(lane); return at?.botId === botId && (room === undefined || at.room === room) })

export const roomScreens = (lanes: readonly string[], room: string): string[] =>
  lanes.filter(lane => placeOf(lane)?.room === room)
