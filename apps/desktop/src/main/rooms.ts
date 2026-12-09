import { listRows, loadBots, onBotTurn, turnKey, readBotTranscript, type ListRows, type VaultPaths } from 'core'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import type { RoomRow } from './friends.js'
import { roomFocused } from './room-window.js'

const TURNS = 40

export interface RoomSeen { since: string; seen: Map<string, string>; file?: string }

export const roomSeen = (now = new Date()): RoomSeen => ({ since: now.toISOString(), seen: new Map() })

const keep = (seen: RoomSeen): Promise<void> => seen.file ? writeFile(seen.file, JSON.stringify({ since: seen.since, seen: Object.fromEntries(seen.seen) })).catch(() => undefined) : Promise.resolve()

export function storedSeen(file: string, now = new Date()): RoomSeen {
  try {
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { since: string; seen: Record<string, string> }
    if (typeof stored.since === 'string' && stored.seen && typeof stored.seen === 'object') return { since: stored.since, seen: new Map(Object.entries(stored.seen).filter(([, key]) => typeof key === 'string')), file }
  } catch {
  }
  const fresh = { ...roomSeen(now), file }
  void keep(fresh)
  return fresh
}

export async function lookAt(paths: VaultPaths, seen: RoomSeen, room: string): Promise<boolean> {
  const last = (await readBotTranscript(paths, room, 1).catch(() => []))[0]
  if (!last || seen.seen.get(room) === turnKey(last)) return false
  seen.seen.set(room, turnKey(last))
  await keep(seen)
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
