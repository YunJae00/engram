import { appendBotTurn, changeRooms, inboxItem, isGroupRoom, latest, loadBots, mentionRoster, mentions, newTurnId, openItems, peerRoster, readBotTranscript, readFriends, readRooms, roomEvent, speakers, withoutSecrets, type VaultPaths } from 'core'
import { flog } from './flog.js'
import type { ChatRequestDto, EngramEvent } from '../shared/types.js'
import type { Accepted, TaskTurn } from './task-runner.js'
import { EVERYONE, EVERYONE_HANDLES } from './locale/mention-all.js'
import { botChannel, place } from '../shared/place.js'

export interface RoomTalkDeps {
  paths: VaultPaths
  accept(request: ChatRequestDto, kind: 'user', options: { room: string; after?: { botId: string; id: string }; unaddressed?: true }): Promise<Accepted>
  speaking(room: string): string | undefined
  broadcast(event: EngramEvent): void
  stops(room: string): number
}

interface Said { message: string; attachments: readonly string[]; turn: string; re?: string | undefined }

export function roomTalk(deps: RoomTalkDeps) {
  const { paths } = deps
  const request = (room: string, botId: string, said: Said): ChatRequestDto => ({ engineId: '', botId, channel: place(room, botId).channel, message: said.message, history: [], turn: said.turn, ...(said.attachments.length ? { attachments: [...said.attachments] } : {}), ...(said.re ? { re: said.re } : {}) })
  const heard = (room: string, said: Said, named: readonly string[]) => appendBotTurn(paths, room, { role: 'user', text: withoutSecrets(said.message, said.message), at: new Date().toISOString(), turn: said.turn, ...(named.length ? { mentions: [...named] } : {}), ...(said.re ? { re: said.re } : {}), ...(said.attachments.length ? { attachments: [...said.attachments] } : {}) })
  const ask = async (room: string, who: readonly string[], said: Said, after?: { botId: string; id: string }): Promise<void> => {
    deps.broadcast({ type: 'bot:working', channel: botChannel(room), working: false })
    for (const botId of who) {
      const accepted = await deps.accept(request(room, botId, said), 'user', { room, ...(after ? { after } : {}) })
      if (!accepted.id) continue
      const by = { botId, id: accepted.id }
      after = by
      void accepted.done.then(() => named(room, by, said)).catch(error => flog('room', error))
    }
  }
  const hearAll = async (room: string, members: readonly string[], said: Said, first: string | undefined): Promise<void> => {
    deps.broadcast({ type: 'bot:working', channel: botChannel(room), working: false })
    const stopsBefore = deps.stops(room)
    const accepted = await Promise.all(members.map(botId => deps.accept(request(room, botId, said), 'user', { room, unaddressed: true })))
    if (!first || !accepted.some(one => one.id)) return
    void Promise.all(accepted.map(async (one, at) => { if (!one.id) return; await one.done.catch(() => undefined); await named(room, { botId: members[at]!, id: one.id }, said) })).then(async () => {
      const ended = (await Promise.all(accepted.map((one, at) => one.id ? inboxItem(paths, members[at]!, one.id) : undefined))).every(item => !item || ['done', 'failed', 'dropped'].includes(item.state))
      const answered = (await readBotTranscript(paths, room)).some(one => one.turn === said.turn && one.role === 'assistant' && !!one.by)
      if (ended && !answered && deps.stops(room) === stopsBefore) await ask(room, [first], said)
    }).catch(error => flog('room', error))
  }
  const named = async (room: string, by: { botId: string; id: string }, said: Said): Promise<void> => {
    const kept = (await readRooms(paths)).find(one => one.id === room && !one.archived)
    if (!kept) return
    const transcript = (await readBotTranscript(paths, room)).filter(one => one.turn === said.turn)
    const own = transcript.filter(one => one.role === 'assistant' && one.by?.id === by.botId).map(one => one.text).join('\n')
    const taken = new Set([...(await openItems(paths)).filter(item => item.room === room && item.turn === said.turn).map(item => item.botId), ...transcript.flatMap(one => one.by ? [one.by.id] : [])])
    const who = mentions(own, (await loadBots(paths)).filter(bot => kept.members.includes(bot.id))).filter(id => !taken.has(id))
    if (who.length) await ask(room, who, said, by)
  }
  const group = async (room: string, said: Said): Promise<void> => {
    const speaking = deps.speaking(room)
    const kept = (await readRooms(paths)).find(one => one.id === room && !one.archived)
    if (!kept) return
    const bots = await loadBots(paths)
    const named = mentions(said.message, [...mentionRoster(bots, room), ...EVERYONE_HANDLES.map(name => ({ id: EVERYONE, name }))])
    const joining = named.filter(id => id !== EVERYONE && !kept.members.includes(id))
    const joined = joining.length ? await changeRooms(paths, (rooms, bots) => { const one = rooms.find(r => r.id === room)!; one.members.push(...joining); return bots }) : undefined
    const members = joined?.ok ? [...kept.members, ...joining] : kept.members
    if (joined?.ok) for (const id of joining) await roomEvent(paths, room, { kind: 'joined', who: { id, name: joined.value.find(bot => bot.id === id)?.name.trim() ?? '' } })
    if (joined?.ok) deps.broadcast({ type: 'room:changed', room })
    const asked = named.filter(id => members.includes(id))
    const replied = said.re ? (await readBotTranscript(paths, room)).find(one => one.id === said.re && one.role === 'assistant')?.by?.id : undefined
    await heard(room, said, asked)
    const who = speakers({ ...kept, members }, asked, named.includes(EVERYONE), replied)
    if (asked.length || named.includes(EVERYONE) || (replied && members.includes(replied))) await ask(room, who, said)
    else if (mentions(said.message, peerRoster((await readFriends(paths)).friends, bots)).length) await ask(room, [latest({ ...kept, members }, speaking)!], said)
    else await hearAll(room, who, said, latest({ ...kept, members }, speaking))
  }
  return async function talk(room: string, message: string, attachments: readonly string[] = [], turn = newTurnId(), re?: string): Promise<boolean> {
    if (!isGroupRoom(room)) return false
    await group(room, { message, attachments, turn, re })
    return true
  }
}

export const withContext = (turn: TaskTurn, note: string): TaskTurn => Object.defineProperties<TaskTurn>({}, { ...Object.getOwnPropertyDescriptors(turn), context: { get: () => [note, turn.context].filter(Boolean).join('\n\n'), enumerable: true } })
