import { appendBotTurn, changeRooms, isGroupRoom, loadBots, mentionRoster, mentions, newTurnId, readRooms, roomEvent, speakers, withoutSecrets, type VaultPaths } from 'core'
import type { ChatRequestDto, EngramEvent } from '../shared/types.js'
import type { Accepted } from './task-runner.js'
import { EVERYONE, EVERYONE_HANDLES } from './locale/mention-all.js'
import { stopAsked } from './locale/stop-words.js'

export interface RoomTalkDeps {
  paths: VaultPaths
  accept(request: ChatRequestDto, kind: 'user', options: { room: string; after?: { botId: string; id: string } }): Promise<Accepted>
  stop(room: string): Promise<void>
  broadcast(event: EngramEvent): void
}

export function roomTalk(deps: RoomTalkDeps) {
  const { paths } = deps
  const heard = (room: string, message: string, attachments: readonly string[], turn: string, named: readonly string[]) => appendBotTurn(paths, room, { role: 'user', text: withoutSecrets(message, message), at: new Date().toISOString(), turn, ...(named.length ? { mentions: [...named] } : {}), ...(attachments.length ? { attachments: [...attachments] } : {}) })
  const ask = async (room: string, who: readonly string[], message: string, attachments: readonly string[], turn: string): Promise<void> => {
    deps.broadcast({ type: 'bot:working', channel: `bot-${room}`, working: false })
    let after: { botId: string; id: string } | undefined
    for (const botId of who) {
      const accepted = await deps.accept({ engineId: '', botId, channel: `bot-${botId}`, message, history: [], turn, ...(attachments.length ? { attachments: [...attachments] } : {}) }, 'user', { room, ...(after ? { after } : {}) })
      if (accepted.id) after = { botId, id: accepted.id }
    }
  }
  const group = async (room: string, message: string, attachments: readonly string[], turn: string): Promise<void> => {
    const kept = (await readRooms(paths)).find(one => one.id === room && !one.archived)
    if (!kept) return
    if (stopAsked(message)) { await heard(room, message, attachments, turn, []); await deps.stop(room); return }
    const named = mentions(message, [...mentionRoster(await loadBots(paths), room), ...EVERYONE_HANDLES.map(name => ({ id: EVERYONE, name }))])
    const joining = named.filter(id => id !== EVERYONE && !kept.members.includes(id))
    const joined = joining.length ? await changeRooms(paths, (rooms, bots) => { const one = rooms.find(r => r.id === room)!; one.members.push(...joining); return bots }) : undefined
    const members = joined?.ok ? [...kept.members, ...joining] : kept.members
    if (joined?.ok) for (const id of joining) await roomEvent(paths, room, { kind: 'joined', who: { id, name: joined.value.find(bot => bot.id === id)?.name.trim() ?? '' } })
    if (joined?.ok) deps.broadcast({ type: 'room:changed', room })
    const asked = named.filter(id => members.includes(id))
    await heard(room, message, attachments, turn, asked)
    await ask(room, speakers({ ...kept, members }, asked, named.includes(EVERYONE)), message, attachments, turn)
  }
  return async function talk(room: string, message: string, attachments: readonly string[] = [], turn = newTurnId()): Promise<boolean> {
    if (isGroupRoom(room)) { await group(room, message, attachments, turn); return true }
    const guests = stopAsked(message) ? [] : mentions(message, mentionRoster(await loadBots(paths), room))
    if (!guests.length) return false
    await heard(room, message, attachments, turn, guests)
    await ask(room, guests, message, attachments, turn)
    return true
  }
}
