import { listRows, loadBots, onBotTurn, turnKey, readBotTranscript, type ListRows, type VaultPaths } from 'core'
import type { RoomRow } from './friends.js'
import { roomFocused } from './room-window.js'

const TURNS = 40

export interface RoomSeen { since: string; seen: Map<string, string> }

export const roomSeen = (now = new Date()): RoomSeen => ({ since: now.toISOString(), seen: new Map() })

export async function lookAt(paths: VaultPaths, seen: RoomSeen, room: string): Promise<boolean> {
  const last = (await readBotTranscript(paths, room, 1).catch(() => []))[0]
  if (!last || seen.seen.get(room) === turnKey(last)) return false
  seen.seen.set(room, turnKey(last))
  return true
}

export const seeLanded = (paths: VaultPaths, seen: RoomSeen, changed: (room: string) => void): void => onBotTurn(room => { if (roomFocused(room)) void lookAt(paths, seen, room).then(moved => { if (moved) changed(room) }) })

export async function readList(paths: VaultPaths, friends: readonly RoomRow[], working: readonly string[], seen: RoomSeen): Promise<ListRows> {
  const turns = (room: string) => readBotTranscript(paths, room, TURNS).catch(() => [])
  const bots = await loadBots(paths)
  return listRows({
    bots: await Promise.all(bots.map(async bot => ({ id: bot.id, name: bot.name, createdAt: bot.createdAt, role: bot.purpose, ...bot.primary ? { primary: true as const } : {}, ...bot.avatar ? { avatar: bot.avatar } : {}, turns: await turns(bot.id) }))),
    friends: await Promise.all(friends.map(async one => ({ ...one, turns: await turns(one.room) }))),
    working,
    seen: Object.fromEntries(seen.seen),
    since: seen.since,
  })
}

export async function isOwnRoom(paths: VaultPaths, room: string): Promise<boolean> {
  return (await loadBots(paths)).some(bot => bot.id === room)
}
