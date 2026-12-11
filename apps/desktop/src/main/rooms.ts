import { readJsonFile, writeJsonFile, jobPart, listRows, listTasks, loadBots, onBotTurn, turnKey, readBotTranscript, type DelegatedTask, type ListPal, type ListRows, type VaultPaths, type WaitFacts } from 'core'
import type { RoomRow } from './friends.js'
import { roomFocused } from './room-window.js'
import { openApprovals, openQuestion } from '../shared/task-waits.js'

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

export const seeLanded = (paths: VaultPaths, seen: RoomSeen, changed: (room: string) => void): void => onBotTurn(room => { if (roomFocused(room)) void lookAt(paths, seen, room).then(moved => { if (moved) changed(room) }) })

function personWaits(tasks: readonly DelegatedTask[], rooms: readonly string[], gated: (room: string) => boolean): Record<string, WaitFacts> {
  const waits: Record<string, { approvals: object[]; parts: { state: string }[]; gate?: true; asked?: true }> = {}
  const slot = (room: string) => waits[room] ??= { approvals: [], parts: [] }
  for (const task of new Map(tasks.map(task => [task.botId, task])).values()) {
    slot(task.botId).approvals.push(...openApprovals(task).map(() => ({})))
    if (openQuestion(task)) slot(task.botId).asked = true
  }
  for (const task of tasks) {
    if (task.state !== 'running' && task.state !== 'waiting') continue
    for (const member of task.team?.members ?? []) if (jobPart(member)) slot(task.botId).parts.push({ state: member.state })
  }
  for (const room of rooms) if (gated(room)) slot(room).gate = true
  return waits
}

export async function readList(paths: VaultPaths, circle: readonly ListPal[], friends: readonly RoomRow[], working: readonly string[], seen: RoomSeen, gated: (room: string) => boolean = () => false): Promise<ListRows> {
  const turns = (room: string) => readBotTranscript(paths, room, TURNS).catch(() => [])
  const bots = await loadBots(paths)
  const waits = personWaits(await listTasks(paths).catch(() => []), [...bots.map(bot => bot.id), ...friends.map(one => one.room)], gated)
  return listRows({
    bots: await Promise.all(bots.map(async bot => ({ id: bot.id, name: bot.name, createdAt: bot.createdAt, role: bot.purpose, ...bot.primary ? { primary: true as const } : {}, ...bot.avatar ? { avatar: bot.avatar } : {}, turns: await turns(bot.id) }))),
    circle,
    friends: await Promise.all(friends.map(async one => ({ ...one, turns: await turns(one.room) }))),
    working,
    seen: Object.fromEntries(seen.seen),
    since: seen.since,
    waits,
  })
}

export async function isOwnRoom(paths: VaultPaths, room: string): Promise<boolean> {
  return (await loadBots(paths)).some(bot => bot.id === room)
}
