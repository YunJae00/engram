import type { BotAvatar } from './bots.js'
import { scriptLanguage } from './task-proposal.js'
import { friendAsk } from './friend-room.js'
import { messageWords } from './attached-names.js'

export interface ListTurn { id?: string; role: 'user' | 'assistant'; text: string; at: string; progress?: boolean; error?: boolean; unresolved?: boolean; by?: { id: string; name: string }; turn?: string; work?: string[]; attachments?: string[] }
export interface ListBot { id: string; name: string; createdAt: string; role?: string; primary?: true; avatar?: BotAvatar; turns: readonly ListTurn[] }
export interface ListFriend { room: string; friend: string; name: string; owner: string; connected: boolean; seen?: string; tells: boolean; avatar?: BotAvatar; turns: readonly ListTurn[] }
export interface ListPal { friend: string; owner: string; connected: boolean }
export interface ListGroup { room: string; name: string; members: readonly string[]; createdAt: string; speaking?: string; live?: readonly string[]; turns: readonly ListTurn[] }
export interface ListInput { bots: readonly ListBot[]; circle: readonly ListPal[]; friends: readonly ListFriend[]; groups?: readonly ListGroup[]; working: readonly string[]; waiting?: readonly string[]; queued?: Readonly<Record<string, number>>; steps?: Readonly<Record<string, string>>; seen: Readonly<Record<string, readonly string[]>>; since: string }

export interface ListRow {
  room: string
  kind: 'bot' | 'friend' | 'group'
  name: string
  line: string
  lang: 'ko' | 'en'
  mine: boolean
  at?: string
  unread: number
  working: boolean
  waiting?: true
  queued?: number
  from?: string
  request?: true
  saying?: string
  step?: string
  failed?: true
  primary?: true
  role?: string
  avatar?: BotAvatar
  owner?: string
  connected?: boolean
  seen?: string
  tells?: boolean
  members?: string[]
  speaker?: string
  live?: string[]
}
export interface ListSection { friend?: string; owner?: string; connected?: boolean; group?: true; rows: ListRow[] }
export interface ListRows { people: ListSection[]; chats: ListRow[] }

const LINE_CHARS = 120

export const turnKey = (turn: ListTurn): string => JSON.stringify([turn.at, turn.role, turn.text])
export const countsUnread = (turn: ListTurn): boolean => !turn.progress && !turn.error && !!turn.text.trim() && turn.role === 'assistant'
const LINE_SCAN = 40

export function lineOf(text: string): string {
  const first = text.split('\n', LINE_SCAN).map(one => one.slice(0, LINE_CHARS * 4).replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]+/g, '').replace(/^\s*(?:#+|>|[-+]|\d+\.)\s+/, '').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim()).find(Boolean) ?? ''
  return first.length > LINE_CHARS ? `${first.slice(0, LINE_CHARS - 1)}…` : first
}

function row(room: string, kind: ListRow['kind'], name: string, turns: readonly ListTurn[], input: ListInput): ListRow {
  const words = (turn: ListTurn): string => messageWords(turn.text, turn.attachments)
  const said = turns.filter(turn => !turn.progress && !turn.error && words(turn).trim())
  const last = said.at(-1)
  const ask = kind === 'friend' ? friendAsk(turns) : undefined
  const working = ask === 'asking' || input.working.includes(room)
  const latest = turns.filter(turn => words(turn).trim() && !turn.error).at(-1)
  const mark = input.seen[room], known = new Set(mark)
  const upTo = Math.max(-1, ...turns.map((turn, at) => known.has(turnKey(turn)) ? at : -1))
  const fresh = mark === undefined ? turns.filter(turn => turn.at > input.since) : turns.filter((turn, at) => at > upTo && !(turn.id && known.has(turn.id)))
  const asked = [...said].reverse().find(turn => turn.role === 'user' && turn.text.trim())?.text ?? said[0]?.text ?? ''
  return {
    room, kind, name,
    line: last ? lineOf(words(last)) : '',
    lang: scriptLanguage(asked) === 'Korean' ? 'ko' : 'en',
    mine: last?.role === 'user' && !last.by,
    ...(last?.by ? { from: last.by.name } : {}),
    ...(last?.by && last.role === 'user' ? { request: true as const } : {}),
    ...last ? { at: last.at } : {},
    unread: fresh.filter(countsUnread).length,
    working,
    ...ask === 'waiting' || input.waiting?.includes(room) ? { waiting: true as const } : {},
    ...working && latest?.role === 'assistant' ? { saying: lineOf(latest.text) } : {},
    ...working && input.steps?.[room] ? { step: input.steps[room] } : {},
    ...input.queued?.[room] ? { queued: input.queued[room] } : {},
    ...!working && (ask === 'refused' || turns.at(-1)?.error || turns.some(turn => turn.unresolved)) ? { failed: true as const } : {},
  }
}

export function listRows(input: ListInput): ListRows {
  const ids = new Set<string>()
  const bots = input.bots.filter(bot => { if (ids.has(bot.id)) return false; ids.add(bot.id); return true })
  const ordered = [...bots].sort((a, b) => Number(!!b.primary) - Number(!!a.primary) || a.createdAt.localeCompare(b.createdAt))
  const mine = ordered.map(bot => ({ ...row(bot.id, 'bot', bot.name, bot.turns, input), ...bot.primary ? { primary: true as const } : {}, ...bot.role?.trim() ? { role: bot.role.trim() } : {}, ...bot.avatar ? { avatar: bot.avatar } : {} }))
  const friends = [...input.circle].sort((a, b) => a.owner.localeCompare(b.owner, 'ko') || a.friend.localeCompare(b.friend)).map(({ friend, owner, connected }) => ({
    friend,
    owner,
    connected,
    rows: input.friends.filter(one => one.friend === friend).map(one => ({ ...row(one.room, 'friend', one.name, one.turns, input), owner, connected: one.connected, ...one.seen ? { seen: one.seen } : {}, tells: one.tells, ...one.avatar ? { avatar: one.avatar } : {} })),
  }))
  const groups = [...input.groups ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(one => ({ ...row(one.room, 'group', one.name, one.turns, input), members: [...one.members], ...one.speaking ? { speaker: one.speaking } : {}, ...one.live?.length ? { live: [...one.live] } : {} }))
  const people: ListSection[] = [{ rows: mine }, ...groups.length ? [{ group: true as const, rows: groups }] : [], ...friends]
  const chats = people.flatMap(section => section.rows).filter(one => one.at).sort((a, b) => b.at!.localeCompare(a.at!))
  return { people, chats }
}
