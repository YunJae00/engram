import type { BotDto } from '../../../shared/types.js'
import { Avatar, avatarImage } from './Avatar.js'

export function BotEmpty({ bot }: { bot: BotDto }) {
  return <div className="bot-empty" data-testid="bot-empty">
    <Avatar name={bot.name} seed={bot.id} image={avatarImage(bot.avatar)} size={72} />
    <h2 className="bot-empty-name">{bot.name}</h2>
    {bot.label && <p className="bot-empty-label">{bot.label}</p>}
  </div>
}
