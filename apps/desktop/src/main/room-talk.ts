import { appendBotTurn, changeRooms, isGroupRoom, loadBots, mentionRoster, mentions, newTurnId, openItems, readBotTranscript, readRooms, roomEvent, speakers, withoutSecrets, type VaultPaths } from 'core'
import { flog } from './flog.js'
import type { ChatRequestDto, EngramEvent } from '../shared/types.js'
import type { Accepted, TaskTurn } from './task-runner.js'
import { EVERYONE, EVERYONE_HANDLES } from './locale/mention-all.js'
import { botChannel, place } from '../shared/place.js'

export interface RoomTalkDeps {
  paths: VaultPaths
  accept(request: ChatRequestDto, kind: 'user', options: { room: string; after?: { botId: string; id: string } }): Promise<Accepted>
  broadcast(event: EngramEvent): void
}

export function roomTalk(deps: RoomTalkDeps) {
  const { paths } = deps
  const heard = (room: string, message: string, attachments: readonly string[], turn: string, named: readonly string[]) => appendBotTurn(paths, room, { role: 'user', text: withoutSecrets(message, message), at: new Date().toISOString(), turn, ...(named.length ? { mentions: [...named] } : {}), ...(attachments.length ? { attachments: [...attachments] } : {}) })
  const ask = async (room: string, who: readonly string[], message: string, attachments: readonly string[], turn: string, after?: { botId: string; id: string }): Promise<void> => {
    deps.broadcast({ type: 'bot:working', channel: botChannel(room), working: false })
    for (const botId of who) {
      const accepted = await deps.accept({ engineId: '', botId, channel: place(room, botId).channel, message, history: [], turn, ...(attachments.length ? { attachments: [...attachments] } : {}) }, 'user', { room, ...(after ? { after } : {}) })
      if (!accepted.id) continue
      const by = { botId, id: accepted.id }
      after = by
      void accepted.done.then(() => named(room, by, message, attachments, turn)).catch(error => flog('room', error))
    }
  }
  const named = async (room: string, by: { botId: string; id: string }, message: string, attachments: readonly string[], turn: string): Promise<void> => {
    const kept = (await readRooms(paths)).find(one => one.id === room && !one.archived)
    if (!kept) return
    const transcript = (await readBotTranscript(paths, room)).filter(one => one.turn === turn)
    const said = transcript.filter(one => one.role === 'assistant' && one.by?.id === by.botId).map(one => one.text).join('\n')
    const taken = new Set([...(await openItems(paths)).filter(item => item.room === room && item.turn === turn).map(item => item.botId), ...transcript.flatMap(one => one.by ? [one.by.id] : [])])
    const who = mentions(said, (await loadBots(paths)).filter(bot => kept.members.includes(bot.id))).filter(id => !taken.has(id))
    if (who.length) await ask(room, who, message, attachments, turn, by)
  }
  const group = async (room: string, message: string, attachments: readonly string[], turn: string): Promise<void> => {
    const kept = (await readRooms(paths)).find(one => one.id === room && !one.archived)
    if (!kept) return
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
    if (!isGroupRoom(room)) return false
    await group(room, message, attachments, turn)
    return true
  }
}

export const withContext = (turn: TaskTurn, note: string): TaskTurn => Object.defineProperties<TaskTurn>({}, { ...Object.getOwnPropertyDescriptors(turn), context: { get: () => [note, turn.context].filter(Boolean).join('\n\n'), enumerable: true } })
