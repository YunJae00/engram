import { botChannel } from '../shared/place.js'
import { loadBots, readBotTranscript, type VaultPaths } from 'core'

export function quickBotBounds(point: { x: number; y: number }, area: { x: number; y: number; width: number; height: number }) {
  const margin = 12
  const width = Math.min(480, area.width - margin * 2)
  const height = Math.min(88, area.height - margin * 2)
  return {
    x: Math.round(Math.max(area.x + margin, Math.min(point.x + 16, area.x + area.width - width - margin))),
    y: Math.round(Math.max(area.y + margin, Math.min(point.y + 16, area.y + area.height - height - margin))),
    width, height,
  }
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
