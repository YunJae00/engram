import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { type Bot, type VaultPaths } from 'core'
import { withoutReplies } from 'core/src/agent-history'
import { readLastBotTurn } from 'core/src/bot-transcript'
import { updateBot, type BotPatch } from 'core/src/bots'
import type { BotDto } from '../shared/types.js'

const cached = new Map<string, { stamp: string; value: Promise<BotDto['lastMessage']> }>()

export async function botPreviews(paths: VaultPaths, bots: Bot[]): Promise<BotDto[]> {
  const rows: BotDto[] = []
  for (let offset = 0; offset < bots.length; offset += 8) {
    rows.push(...await Promise.all(bots.slice(offset, offset + 8).map(async bot => {
      if (!/^[\w-]+$/.test(bot.id)) return bot
      const path = join(paths.cache, 'bot-chats', `${bot.id}.jsonl`)
      try {
        const info = await stat(path)
        const stamp = `${info.mtimeMs}:${info.size}`
        let held = cached.get(path)
        if (!held || held.stamp !== stamp) {
          const value = readLastBotTurn(paths, bot.id).then(turn =>
            turn ? { role: turn.role, text: withoutReplies(turn.text).replace(/\s+/g, ' ').trim().slice(0, 200), at: turn.at } : undefined)
          held = { stamp, value }
          if (cached.size >= 256) cached.delete(cached.keys().next().value!)
          cached.set(path, held)
        }
        return { ...bot, lastMessage: await held.value }
      } catch { cached.delete(path); return bot }
    })))
  }
  return rows
}


const BOT_ID = /^[\w-]+$/

export async function botUpdate(paths: VaultPaths, id: unknown, patch: unknown, changed: () => void): Promise<BotDto> {
  if (typeof id !== 'string' || !BOT_ID.test(id)) throw new Error('no such comet')
  const bot = await updateBot(paths, id, patch as BotPatch)
  changed()
  return bot
}
