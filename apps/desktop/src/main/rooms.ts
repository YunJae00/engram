import { placeOf, roomOfChannel } from '../shared/place.js'
import { isGroupRoom, readRooms, readJsonFile, writeJsonFile, listRows, listTasks, loadBots, onBotTurn, openItems, turnKey, readBotTurnsWithUnanswered, type ListPal, type ListRows, type VaultPaths } from 'core'
import type { RoomRow } from './friends.js'
import { roomFocused } from './room-window.js'
import { waitingRooms } from '../shared/task-waits.js'
import { isStep } from '../shared/bot-state.js'
import { workSoFar } from './turn-state.js'
import { ownSteps } from './room-jobs.js'

const TURNS = 40

export interface RoomSeen { since: string; seen: Map<string, string[]>; file?: string }

export const roomSeen = (now = new Date()): RoomSeen => ({ since: now.toISOString(), seen: new Map() })

const keep = (seen: RoomSeen): Promise<void> => seen.file ? writeJsonFile(seen.file, { since: seen.since, seen: Object.fromEntries(seen.seen) }, { backup: true }).catch(() => undefined) : Promise.resolve()

export function storedSeen(file: string, now = new Date()): RoomSeen {
  const kept = readJsonFile(file, value => {
    const stored = value as { since?: unknown; seen?: unknown } | null
    return typeof stored?.since === 'string' && stored.seen && typeof stored.seen === 'object' ? { since: stored.since, seen: new Map(Object.entries(stored.seen).flatMap(([room, mark]): [string, string[]][] => typeof mark === 'string' ? [[room, [mark]]] : Array.isArray(mark) && mark.every(one => typeof one === 'string') ? [[room, mark]] : [])), file } : undefined
  })
  if (kept) return kept
  const fresh = { ...roomSeen(now), file }
  void keep(fresh)
  return fresh
}

export async function lookAt(paths: VaultPaths, seen: RoomSeen, room: string): Promise<boolean> {
  const shown = (await readBotTurnsWithUnanswered(paths, room, TURNS).catch(() => [])).map(turn => turn.id ?? turnKey(turn))
  if (!shown.length || seen.seen.get(room)?.join('\n') === shown.join('\n')) return false
  seen.seen.set(room, shown)
  await keep(seen)
  return true
}

export async function unsee(seen: RoomSeen, room: string, id: string): Promise<void> {
  const mark = seen.seen.get(room)
  if (!mark?.includes(id)) return
  seen.seen.set(room, mark.filter(one => one !== id))
  await keep(seen)
}

export const seeLanded = (paths: VaultPaths, seen: RoomSeen, changed: (room: string) => void): void => onBotTurn(room => { void (roomFocused(room) ? lookAt(paths, seen, room) : Promise.resolve(false)).then(() => changed(room)) })

export async function readList(paths: VaultPaths, circle: readonly ListPal[], friends: readonly RoomRow[], working: readonly string[], seen: RoomSeen, gates: (room: string) => number, speaking: (room: string) => readonly string[] = () => [], held: readonly string[] = []): Promise<ListRows> {
  const turns = (room: string) => readBotTurnsWithUnanswered(paths, room, TURNS).catch(() => [])
  const bots = await Promise.all((await loadBots(paths)).map(async bot => ({ id: bot.id, name: bot.name, createdAt: bot.createdAt, role: bot.purpose, ...bot.primary ? { primary: true as const } : {}, ...bot.avatar ? { avatar: bot.avatar } : {}, turns: await turns(bot.id) })))
  const rooms = await Promise.all(friends.map(async one => ({ ...one, turns: await turns(one.room) })))
  const groups = await Promise.all((await readRooms(paths).catch(() => [])).filter(one => !one.archived).map(async one => { const who = speaking(one.id); return { room: one.id, name: one.name, members: one.members, createdAt: one.createdAt, ...who.length ? { speaking: bots.find(bot => bot.id === who[0])?.name ?? '', live: who } : {}, turns: await turns(one.id) } }))
  const queued: Record<string, number> = {}
  for (const item of await openItems(paths).catch(() => [])) if (item.state === 'queued') queued[item.botId] = (queued[item.botId] ?? 0) + 1
  const tasks = await listTasks(paths).catch(() => [])
  return listRows({
    bots,
    circle,
    friends: rooms,
    groups,
    working: [...working, ...groups.filter(one => one.speaking !== undefined).map(one => one.room)],
    queued,
    steps: { ...ownSteps(tasks), ...Object.fromEntries([...workSoFar].flatMap(([lane, lines]) => { const step = lines.filter(isStep).at(-1); const room = lane.includes('~') ? undefined : roomOfChannel(lane); return room && step ? [[room, step]] : [] })) },
    waiting: [...new Set([...held.flatMap(lane => { const at = placeOf(lane); return at ? [at.botId] : [] }), ...waitingRooms([...bots.map(bot => ({ id: bot.id, busy: working.includes(bot.id), turns: bot.turns })), ...rooms.map(one => ({ id: one.room, busy: working.includes(one.room), friend: true, turns: one.turns }))], tasks, gates)])],
    seen: Object.fromEntries(seen.seen),
    since: seen.since,
  })
}

export async function isOwnRoom(paths: VaultPaths, room: string): Promise<boolean> {
  return isGroupRoom(room) ? (await readRooms(paths)).some(one => one.id === room && !one.archived) : (await loadBots(paths)).some(bot => bot.id === room)
}
