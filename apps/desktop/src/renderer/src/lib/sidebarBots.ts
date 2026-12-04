import type { BotDto } from '../../../shared/types.js'

export function groupSidebarBots(bots: readonly BotDto[]): { hero: BotDto | null; listed: BotDto[]; hidden: BotDto[] } {
  const hero = bots.find(bot => bot.primary === true) ?? null
  const listed: BotDto[] = [], hidden: BotDto[] = []
  for (const bot of bots) if (bot !== hero) (bot.hidden === true ? hidden : listed).push(bot)
  return { hero, listed, hidden }
}
