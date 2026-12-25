import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appendBotTurn, loadBots, type Bot, type BotTurn, type RoomEvent } from './bots.js'
import { groupHistory, type InboxItem } from './bot-inbox.js'
import { GROUP_MAX, GROUP_MIN, GROUP_ROOM, isGroupRoom } from './group-shape.js'
import { contextExcerpt } from './context-excerpt.js'
import { writeJsonFile } from './json-file.js'
import { isUntitledBotName } from './untitled-bot.js'
import type { VaultPaths } from './vault.js'


export interface GroupRoom { id: string; name: string; named?: true; members: string[]; createdAt: string; lastActive?: string[]; archived?: true }
export type RoomRefusal = 'too-few' | 'too-many' | 'twice' | 'not-mine' | 'no-room'


const file = (paths: VaultPaths): string => join(paths.cache, 'rooms.json')

const readable = (value: unknown): value is GroupRoom => {
  const one = value as Partial<GroupRoom> | null
  return typeof one?.id === 'string' && isGroupRoom(one.id) && typeof one.name === 'string' && typeof one.createdAt === 'string' && Array.isArray(one.members) && one.members.every(id => typeof id === 'string') && (one.lastActive === undefined || Array.isArray(one.lastActive))
}

async function readRaw(paths: VaultPaths): Promise<unknown[]> {
  try {
    const raw = JSON.parse(await readFile(file(paths), 'utf8')) as { rooms?: unknown } | null
    return Array.isArray(raw?.rooms) ? raw.rooms : []
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

export async function readRooms(paths: VaultPaths): Promise<GroupRoom[]> {
  return (await readRaw(paths)).filter(readable)
}

export function roomRefusal(room: Pick<GroupRoom, 'members'>, mine: readonly string[]): RoomRefusal | undefined {
  if (new Set(room.members).size !== room.members.length) return 'twice'
  if (room.members.some(id => !mine.includes(id))) return 'not-mine'
  if (room.members.length < GROUP_MIN) return 'too-few'
  if (room.members.length > GROUP_MAX) return 'too-many'
  return undefined
}

export const generatedName = (members: readonly string[], bots: readonly Pick<Bot, 'id' | 'name'>[]): string =>
  members.map(id => bots.find(bot => bot.id === id)?.name.trim() ?? '').filter(name => name && !isUntitledBotName(name)).join(', ')

let queue: Promise<unknown> = Promise.resolve()
export function changeRooms<T>(paths: VaultPaths, work: (rooms: GroupRoom[], bots: readonly Bot[]) => T | Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: RoomRefusal; room: string }> {
  const next = queue.then(async () => {
    const raw = await readRaw(paths), rooms = raw.filter(readable), bots = await loadBots(paths)
    const before = new Map(rooms.map(room => [room.id, JSON.stringify(room)]))
    const value = await work(rooms, bots)
    const mine = bots.filter(bot => !bot.hidden).map(bot => bot.id)
    for (const room of rooms) {
      if (before.get(room.id) === JSON.stringify(room)) continue
      const reason = room.archived ? undefined : roomRefusal(room, mine)
      if (reason) return { ok: false as const, reason, room: room.id }
      if (!room.named) room.name = generatedName(room.members, bots)
    }
    if (rooms.every(room => before.get(room.id) === JSON.stringify(room)) && rooms.length === before.size) return { ok: true as const, value }
    await mkdir(paths.cache, { recursive: true })
    await writeJsonFile(file(paths), { rooms: [...rooms, ...raw.filter(one => !readable(one))] }, { space: 2 })
    return { ok: true as const, value }
  })
  queue = next.catch(() => undefined)
  return next
}

export const newRoom = (members: readonly string[], bots: readonly Pick<Bot, 'id' | 'name'>[], now = new Date()): GroupRoom => ({ id: `${GROUP_ROOM}${randomUUID()}`, name: generatedName(members, bots), members: [...members], createdAt: now.toISOString() })

export function speakers(room: Pick<GroupRoom, 'members' | 'lastActive'>, mentioned: readonly string[], everyone: boolean, replied?: string, owner?: string): string[] {
  const named = replied && room.members.includes(replied) ? [replied, ...mentioned.filter(id => id !== replied)] : mentioned
  const asked = everyone ? [...room.members, ...named.filter(id => !room.members.includes(id))] : [...named]
  return asked.length ? asked : [...new Set([owner ?? '', ...room.lastActive ?? [], ...room.members])].filter(id => room.members.includes(id))
}

export const latest = (room: Pick<GroupRoom, 'members' | 'lastActive'>, speaking?: string): string | undefined => [speaking, ...room.lastActive ?? []].find(id => id && room.members.includes(id)) ?? room.members[0]

export async function spoke(paths: VaultPaths, room: string, botId: string): Promise<void> {
  if (isGroupRoom(room)) await changeRooms(paths, rooms => { const one = rooms.find(kept => kept.id === room); if (one) one.lastActive = [botId, ...(one.lastActive ?? []).filter(id => id !== botId)] })
}

export const roomEvent = (paths: VaultPaths, room: string, event: RoomEvent, now = new Date()): Promise<boolean> => appendBotTurn(paths, room, { role: 'assistant', text: '', at: now.toISOString(), event })

export interface RoomView { id: string; name: string; named?: true; group: boolean; members: Bot[] }
export async function roomView(paths: VaultPaths, id: string): Promise<RoomView | undefined> {
  const bots = (await loadBots(paths)).filter(bot => !bot.hidden)
  if (!isGroupRoom(id)) { const own = bots.find(bot => bot.id === id); return own && { id, name: own.name.trim(), group: false, members: [own] } }
  const room = (await readRooms(paths)).find(one => one.id === id && !one.archived)
  return room && { id, name: room.name, ...(room.named ? { named: true as const } : {}), group: true, members: room.members.flatMap(member => bots.filter(bot => bot.id === member)) }
}

export function roomTurns<T extends BotTurn>(transcript: readonly T[], turn: string | undefined): { history: T[]; said: { name: string; text: string }[] } {
  const asked = transcript.findIndex(one => one.role === 'user' && !one.by && one.turn === turn)
  const said = asked < 0 ? [] : transcript.slice(asked + 1).filter(one => one.role === 'assistant' && !!one.by && one.turn === turn && !one.progress && !one.error && one.text.trim()).map(one => ({ name: one.by!.name, text: one.text }))
  return { history: groupHistory(asked < 0 ? transcript : transcript.slice(0, asked)), said }
}

export const stillToAnswer = (items: readonly Pick<InboxItem, 'botId' | 'room' | 'kind' | 'state'>[], room: string, self: string): string[] => [...new Set(items.filter(item => item.room === room && item.kind === 'user' && item.state === 'queued' && item.botId !== self).map(item => item.botId))]

export function roomNote(room: RoomView, speaker: string, said: readonly { name: string; text: string }[], addressed = false, next: readonly string[] = []): string {
  const others = room.members.filter(bot => bot.id !== speaker).map(bot => bot.name.trim()), me = room.members.find(bot => bot.id === speaker)?.name.trim()
  const after = room.members.filter(bot => next.includes(bot.id)).map(bot => bot.name.trim()), also = [...new Set([...said.map(one => one.name), ...after])].filter(name => name !== me)
  const whose = !addressed ? '' : ` The person addressed this message to you${also.length ? ` and to ${also.join(', ')}: each of you answers it for yourself, in turn` : ''}; an @ in it is that address, not a request to ask anyone.${after.length ? ` ${after.join(', ')} ${after.length > 1 ? 'answer' : 'answers'} after you, so no part of it is handed to them.` : ''}`
  const where = room.group ? `the group room${room.named ? ` "${room.name}"` : ''}${me ? ` as ${me}` : ''}; the others there are the person${others.length ? ` and ${others.join(', ')}` : ''}` : `${room.name}'s chat, where the person called you in by name; ${room.name} is there too`
  const how = room.group
    ? `It is a chat room: answer the person's message itself, as yourself, in a short chat message. Say you will do work only when a tool call of this turn starts it. Never speak for another member. Write @ and a member's name only when the person asked for that member's answer: it makes that member reply, so never to greet, agree or hand a turn on.${whose}`
    : 'Everyone there reads your reply: answer this message as yourself, for your own part.'
  return [`You are speaking in ${where}. ${how}`, ...said.length ? ['Already said there in reply to this message:', ...said.map(one => `${one.name}: ${one.text}`)] : []].join('\n')
}

export function replyNote(target: Pick<BotTurn, 'role' | 'text' | 'by'>, self: string): string {
  const whose = target.role === 'user' ? 'their own earlier message' : target.by && target.by.id !== self ? `${target.by.name.trim()}'s message` : 'your earlier message'
  return `This message is a reply to ${whose}: ${JSON.stringify(contextExcerpt(target.text, 600))}`
}
