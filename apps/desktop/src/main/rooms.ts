import { readJsonFile, writeJsonFile, listRows, listTasks, loadBots, onBotTurn, openAsk, turnKey, readBotTranscript, type BotTurn, type DelegatedTask, type ListPal, type ListRows, type VaultPaths } from 'core'
import type { RoomRow } from './friends.js'
import { roomFocused } from './room-window.js'
import { asksPerson, gateTask, repliedTo, roomAsk } from '../shared/task-waits.js'

const TURNS = 40

export interface RoomSeen { since: string; seen: Map<string, string>; file?: string }

export const roomSeen = (now = new Date()): RoomSeen => ({ since: now.toISOString(), seen: new Map() })

const keep = (seen: RoomSeen): Promise<void> => seen.file ? writeJsonFile(seen.file, { since: seen.since, seen: Object.fromEntries(seen.seen) }, { backup: true }).catch(() => undefined) : Promise.resolve()

export function storedSeen(file: string, now = new Date()): RoomSeen {
  const kept = readJsonFile(file, value => {
    const stored = value as { since?: unknown; seen?: unknown } | null
    return typeof stored?.since === 'string' && stored.seen && typeof stored.seen === 'object' ? { since: stored.since, seen: new Map(Object.entries(stored.seen).filter((entry): entry is [string, string] => typeof entry[1] === 'string')), file } : undefined
  })
  if (kept) return kept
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

export const seeLanded = (paths: VaultPaths, seen: RoomSeen, changed: (room: string) => void): void => onBotTurn(room => { void (roomFocused(room) ? lookAt(paths, seen, room) : Promise.resolve(false)).then(() => changed(room)) })

const asked = (tasks: readonly DelegatedTask[], room: string, turns: readonly BotTurn[], gate: boolean): boolean => {
  const task = gateTask(tasks, room), last = turns.at(-1)
  return asksPerson(roomAsk({ asking: openAsk(last), task, replied: !!task && repliedTo(task, turns), settled: last?.role === 'assistant' ? last.text : undefined, failed: !!last?.error, gate }))
}

export async function readList(paths: VaultPaths, circle: readonly ListPal[], friends: readonly RoomRow[], working: readonly string[], seen: RoomSeen, gated: (room: string) => boolean = () => false): Promise<ListRows> {
  const turns = (room: string) => readBotTranscript(paths, room, TURNS).catch(() => [])
  const bots = await Promise.all((await loadBots(paths)).map(async bot => ({ bot, turns: await turns(bot.id) })))
  const pals = await Promise.all(friends.map(async one => ({ ...one, turns: await turns(one.room) })))
  const tasks = await listTasks(paths).catch(() => [])
  return listRows({
    bots: bots.map(({ bot, turns }) => ({ id: bot.id, name: bot.name, createdAt: bot.createdAt, role: bot.purpose, ...bot.primary ? { primary: true as const } : {}, ...bot.avatar ? { avatar: bot.avatar } : {}, turns })),
    circle,
    friends: pals,
    working,
    seen: Object.fromEntries(seen.seen),
    since: seen.since,
    needs: [...bots.map(({ bot, turns }) => ({ room: bot.id, turns })), ...pals.map(one => ({ room: one.room, turns: [] }))]
      .filter(one => asked(tasks, one.room, one.turns, gated(one.room))).map(one => one.room),
  })
}

export async function isOwnRoom(paths: VaultPaths, room: string): Promise<boolean> {
  return (await loadBots(paths)).some(bot => bot.id === room)
}
