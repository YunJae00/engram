import { botChannel } from '../shared/place.js'
import { loadBots, readBotTranscript, type VaultPaths } from 'core'

export function pillBounds(area: { x: number; y: number; width: number; height: number }) {
  const margin = 12
  const width = Math.min(420, area.width - margin * 2)
  return { x: Math.round(area.x + (area.width - width) / 2), y: area.y + margin, width, height: Math.min(96, area.height - margin * 2) }
}

export async function quickPrimary(paths: VaultPaths) {
  const primaries = (await loadBots(paths)).filter(bot => bot.primary === true)
  if (primaries.length !== 1) throw new Error('No primary bot to send to. Make one bot primary first.')
  const bot = primaries[0]!
  const channel = botChannel(bot.id)
  return { bot, channel, history: await botHistory(paths, bot.id) }
}

export const botHistory = async (paths: VaultPaths, botId: string) =>
  (await readBotTranscript(paths, botId)).filter(turn => !turn.progress && !turn.error && !turn.sent && !turn.card).map(turn => ({ role: turn.role, text: turn.text, at: turn.at, attachments: turn.attachments }))
