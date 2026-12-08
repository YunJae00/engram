import { listRows, loadBots, readBotTranscript, type ListRows, type VaultPaths } from 'core'
import type { RoomRow } from './friends.js'

const TURNS = 40

export interface RoomSeen { since: string; seen: Map<string, string> }

export const roomSeen = (now = new Date()): RoomSeen => ({ since: now.toISOString(), seen: new Map() })

export const lookAt = (seen: RoomSeen, room: string, now = new Date()): void => { seen.seen.set(room, now.toISOString()) }

export async function readList(paths: VaultPaths, friends: readonly RoomRow[], working: readonly string[], seen: RoomSeen): Promise<ListRows> {
  const turns = (room: string) => readBotTranscript(paths, room, TURNS).catch(() => [])
  const bots = await loadBots(paths)
  return listRows({
    bots: await Promise.all(bots.map(async bot => ({ id: bot.id, name: bot.name, createdAt: bot.createdAt, ...bot.primary ? { primary: true as const } : {}, ...bot.avatar ? { avatar: bot.avatar } : {}, turns: await turns(bot.id) }))),
    friends: await Promise.all(friends.map(async one => ({ ...one, turns: await turns(one.room) }))),
    working,
    seen: Object.fromEntries(seen.seen),
    since: seen.since,
  })
}

export async function isOwnRoom(paths: VaultPaths, room: string): Promise<boolean> {
  return (await loadBots(paths)).some(bot => bot.id === room)
}
