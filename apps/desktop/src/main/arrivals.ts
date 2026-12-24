import { Notification } from 'electron'
import { countsUnread, isGroupRoom, lineOf, loadBots, onBotTurn, readRooms, turnKey, type BotTurn, type DelegatedTask, type VaultPaths } from 'core'
import { flog } from './flog.js'
import { roomFocused } from './room-window.js'

export interface Arrival { room: string; key: string; body: string; by?: string; waits?: true }
export interface Who { title: string; level?: string | undefined }
type Named = (room: string, by?: string) => Promise<Who | undefined>

const TOLD = 1000
const told = new Set<string>()
let surface: (room: string) => void = () => undefined
let named: Named = async () => undefined

export const setSurface = (show: (room: string) => void): void => { surface = show }

export const tells = (arrival: Arrival, who: Who | undefined, focused: boolean): boolean =>
  !!who && !focused && (!!arrival.waits || (who.level ?? 'all') === 'all')

export const turnArrival = (room: string, turn: BotTurn): Arrival | undefined =>
  countsUnread(turn) && !turn.key?.startsWith('first:') ? {
    room,
    key: `${room}:${turn.key ?? turn.id ?? turnKey(turn)}`,
    body: turn.by && isGroupRoom(room) ? `${turn.by.name}: ${lineOf(turn.text)}` : lineOf(turn.text),
    ...turn.by ? { by: turn.by.id } : {},
    ...turn.options?.length ? { waits: true as const } : {},
  } : undefined

export function taskArrival(task: DelegatedTask): Arrival | undefined {
  const open = task.state === 'waiting' ? task.approvals.find(one => !one.answer) : undefined
  return open && { room: task.botId, key: `approval:${task.id}:${open.id}`, body: open.words, waits: true }
}

export async function arrive(arrival: Arrival): Promise<void> {
  if (process.env['ENGRAM_HIDDEN'] === '1' || told.has(arrival.key)) return
  told.add(arrival.key)
  if (told.size > TOLD) told.delete(told.values().next().value!)
  const who = await named(arrival.room, arrival.by)
  if (!tells(arrival, who, roomFocused(arrival.room)) || !Notification.isSupported()) return
  const note = new Notification({ title: who!.title, body: arrival.body })
  note.on('click', () => surface(arrival.room))
  note.show()
}

export const untold = (arrival: Arrival | undefined): void => { if (arrival) told.delete(arrival.key) }

export const arrived = (arrival: Arrival | undefined): void => { if (arrival) void arrive(arrival).catch(error => flog('arrivals', error)) }

export function roomNames(paths: VaultPaths, friendRooms: () => Promise<readonly { room: string; name: string }[]>): Named {
  return async (room, by) => {
    const bots = await loadBots(paths)
    const bot = (id: string | undefined) => bots.find(one => one.id === id)
    if (isGroupRoom(room)) {
      const group = (await readRooms(paths)).find(one => one.id === room && !one.archived)
      return group && { title: group.name, level: bot(by)?.notify }
    }
    const mine = bot(room)
    if (mine) return { title: mine.name, level: mine.notify }
    const theirs = (await friendRooms()).find(one => one.room === room)
    return theirs && { title: theirs.name }
  }
}

export function hearArrivals(names: Named): void {
  named = names
  onBotTurn((room, turn) => { if (turn) arrived(turnArrival(room, turn)) })
}
