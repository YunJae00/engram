export const BOT_STATES = ['idle', 'thinking', 'working', 'waiting', 'blocked', 'done'] as const
export type BotState = typeof BOT_STATES[number]

export interface BotStateInput {
  working?: boolean | undefined
  waiting?: boolean | undefined
  failed?: boolean | undefined
  unread?: number | undefined
  stepping?: boolean | undefined
}

export const botState = (bot: BotStateInput): BotState =>
  bot.waiting ? 'waiting'
    : bot.working ? bot.stepping === false ? 'thinking' : 'working'
      : bot.failed ? 'blocked'
        : bot.unread ? 'done'
          : 'idle'
