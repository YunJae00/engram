import type { BotState } from '../../../shared/bot-state.js'
import type { BotDto } from '../../../shared/types.js'
import { Avatar, avatarFace } from './Avatar.js'

export function BotEmpty({ bot, state }: { bot: BotDto; state?: BotState | undefined }) {
  return <div className="bot-empty" data-testid="bot-empty">
    <Avatar name={bot.name} seed={bot.id} {...avatarFace(bot.avatar)} size={72} state={state} />
    <h2 className="bot-empty-name">{bot.name}</h2>
    {bot.label && <p className="bot-empty-label">{bot.label}</p>}
  </div>
}
