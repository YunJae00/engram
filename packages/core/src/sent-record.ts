import { appendBotTurn, keptTurn, replaceBotTurn, type BotTurn, type SentState } from './bots.js'
import { CUT_SHORT } from './company-tools.js'
import { handedFrom, listTasks, type DelegatedTask, type TeamMember } from './delegated-tasks.js'
import { partView, type PartViewState } from './job-ledger.js'
import { friendRoom } from './friend-room.js'
import type { VaultPaths } from './vault.js'

export interface SentWho { id: string; name: string }
export interface SentPart { id: string; brief: string }

const markerKey = (job: string, to?: string): string => `sent:${job}:${to ?? 'helpers'}`
export const briefKey = (job: string, part: string): string => `brief:${job}:${part}`
export const resultKey = (job: string): string => `${job}:result`
export const backKey = (job: string, part: string): string => `back:${job}:${part}`

export async function putTurn(paths: VaultPaths, room: string, turn: BotTurn, allowed: () => boolean = () => true, replace = false): Promise<{ stored: boolean; replaced?: BotTurn }> {
  const kept = replace && turn.key ? await keptTurn(paths, room, turn.key) : undefined
  if (!kept) return { stored: await appendBotTurn(paths, room, turn, allowed) }
  return allowed() && await replaceBotTurn(paths, room, turn.key!, { ...turn, at: kept.at }) ? { stored: true, replaced: kept } : { stored: false }
}

export function sentState(states: readonly PartViewState[]): SentState {
  if (states.some(one => one === 'running')) return 'running'
  if (states.some(one => one === 'queued')) return 'queued'
  if (states.some(one => one === 'waiting')) return 'waiting'
  if (states.some(one => one === 'failed')) return 'failed'
  if (states.some(one => one === 'stopped')) return 'stopped'
  if (states.some(one => one === 'partial')) return 'partial'
  return 'done'
}

export function handBackText(m: TeamMember): string {
  return (m.state === 'done' || m.state === 'released') && !m.ended ? (m.result ?? '').replace(CUT_SHORT, '').trim() : ''
}

export const shownBrief = (brief: string): string => handedFrom(brief)?.brief || brief

export async function recordSent(paths: VaultPaths, sent: { from: SentWho; job: string; parts: SentPart[]; to?: SentWho; at?: string; state?: Extract<SentState, 'queued' | 'running' | 'done'> }): Promise<void> {
  if (!sent.parts.length) return
  const at = sent.at ?? new Date().toISOString()
  const key = markerKey(sent.job, sent.to?.id)
  const job = (await listTasks(paths)).find(one => one.id === sent.job), where = job ? markerRoom(job, sent.from.id) : sent.from.id
  const kept = await keptTurn(paths, where, key)
  const parts = [...new Set([...(kept?.sent?.parts ?? []), ...sent.parts.map(one => one.id)])]
  const mark: BotTurn = {
    role: 'assistant', text: '', at: kept?.at ?? at, key,
    sent: { job: sent.job, parts, state: kept?.sent?.state === 'running' ? 'running' : sent.state ?? 'running', ...(sent.to ? { to: sent.to } : { helpers: parts.length }) },
  }
  if (kept) await replaceBotTurn(paths, where, key, mark)
  else await appendBotTurn(paths, where, mark)
  if (!sent.to) return
  for (const part of sent.parts) {
    await appendBotTurn(paths, sent.to.id, { role: 'user', text: shownBrief(part.brief), at, by: sent.from, job: sent.job, part: part.id, key: briefKey(sent.job, part.id) })
  }
}

export const partRoom = (m: Pick<TeamMember, 'botId' | 'role' | 'friend' | 'friendBot'>): SentWho | undefined => m.friend ? { id: friendRoom(m.friend, m.friendBot), name: m.role } : m.botId ? { id: m.botId, name: m.role } : undefined

export const senderId = (task: DelegatedTask, m: TeamMember): string => m.askedBy ?? m.givenBy?.botId ?? task.botId
const markerRoom = (task: Pick<DelegatedTask, 'botId' | 'room'>, from: string): string => from === task.botId ? task.room ?? from : from
export const markerAt = (task: DelegatedTask, m: TeamMember): { room: string; key: string } => ({ room: markerRoom(task, senderId(task, m)), key: markerKey(task.id, partRoom(m)?.id) })

export async function notePartEnd(paths: VaultPaths, task: DelegatedTask, id: string): Promise<void> {
  const members = task.team?.members ?? []
  const mine = members.find(one => one.id === id)
  if (!mine) return
  const to = partRoom(mine)
  const from = senderId(task, mine)
  const siblings = members.filter(one => senderId(task, one) === from && (partRoom(one)?.id ?? '') === (to?.id ?? '') && (to ? true : !partRoom(one)))
  const state = sentState(siblings.map(partView))
  const key = markerKey(task.id, to?.id), where = markerRoom(task, from)
  const kept = await keptTurn(paths, where, key)
  if (kept?.sent) {
    await replaceBotTurn(paths, where, key, { ...kept, sent: { ...kept.sent, parts: siblings.map(one => one.id), state, ...(to ? { to } : { helpers: siblings.length }) } })
  }
}
