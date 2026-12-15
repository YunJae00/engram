import { appendBotTurn, loadBots, mentionRoster, mentions, newTurnId, withoutSecrets, type VaultPaths } from 'core'
import type { ChatRequestDto, EngramEvent } from '../shared/types.js'
import type { Accepted } from './task-runner.js'
import { stopAsked } from './locale/stop-words.js'

export interface RoomTalkDeps {
  paths: VaultPaths
  accept(request: ChatRequestDto, kind: 'user', options: { room: string; after?: { botId: string; id: string } }): Promise<Accepted>
  broadcast(event: EngramEvent): void
}

export function roomTalk(deps: RoomTalkDeps) {
  const { paths } = deps
  const ask = async (room: string, speakers: readonly string[], message: string, attachments: readonly string[], turn: string): Promise<void> => {
    let after: { botId: string; id: string } | undefined
    for (const botId of speakers) {
      const accepted = await deps.accept({ engineId: '', botId, channel: `bot-${botId}`, message, history: [], turn, ...(attachments.length ? { attachments: [...attachments] } : {}) }, 'user', { room, ...(after ? { after } : {}) })
      if (accepted.id) after = { botId, id: accepted.id }
    }
  }
  return async function talk(room: string, message: string, attachments: readonly string[] = [], turn = newTurnId()): Promise<boolean> {
    const guests = stopAsked(message) ? [] : mentions(message, mentionRoster(await loadBots(paths), room))
    if (!guests.length) return false
    await appendBotTurn(paths, room, { role: 'user', text: withoutSecrets(message, message), at: new Date().toISOString(), mentions: guests, turn, ...(attachments.length ? { attachments: [...attachments] } : {}) })
    deps.broadcast({ type: 'bot:working', channel: `bot-${room}`, working: false })
    await ask(room, guests, message, attachments, turn)
    return true
  }
}
