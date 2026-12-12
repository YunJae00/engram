import { appendBotTurn, keptTurn, replaceBotTurn, type BotTurn, type SentState } from './bots.js'
import { CUT_SHORT } from './company-tools.js'
import { handedFrom, type DelegatedTask, type TeamMember } from './delegated-tasks.js'
import { partView, type PartViewState } from './job-ledger.js'
import type { VaultPaths } from './vault.js'

export interface SentWho { id: string; name: string }
export interface SentPart { id: string; brief: string }

const markerKey = (job: string, to?: string): string => `sent:${job}:${to ?? 'helpers'}`
export const briefKey = (job: string, part: string): string => `brief:${job}:${part}`
export const backKey = (job: string, part: string): string => `back:${job}:${part}`

export function sentState(states: readonly PartViewState[]): SentState {
  if (states.some(one => one === 'running')) return 'running'
  if (states.some(one => one === 'waiting')) return 'waiting'
  if (states.some(one => one === 'failed')) return 'failed'
  if (states.some(one => one === 'partial')) return 'partial'
  return 'done'
}

export function handBackText(m: TeamMember): string {
  if (m.state !== 'done' && m.state !== 'released') return ''
  const text = (m.result ?? '').replace(CUT_SHORT, '').trim()
  return !text || text.startsWith('Failed:') ? '' : text
}

const shownBrief = (brief: string): string => handedFrom(brief)?.brief || brief

export async function recordSent(paths: VaultPaths, sent: { from: SentWho; job: string; parts: SentPart[]; to?: SentWho; at?: string }): Promise<void> {
  if (!sent.parts.length) return
  const at = sent.at ?? new Date().toISOString()
  const key = markerKey(sent.job, sent.to?.id)
  const kept = await keptTurn(paths, sent.from.id, key)
  const parts = [...new Set([...(kept?.sent?.parts ?? []), ...sent.parts.map(one => one.id)])]
  const mark: BotTurn = {
    role: 'assistant', text: '', at: kept?.at ?? at, key,
    sent: { job: sent.job, parts, state: 'running', ...(sent.to ? { to: sent.to } : { helpers: parts.length }) },
  }
  if (kept) await replaceBotTurn(paths, sent.from.id, key, mark)
  else await appendBotTurn(paths, sent.from.id, mark)
  if (!sent.to) return
  for (const part of sent.parts) {
    await appendBotTurn(paths, sent.to.id, { role: 'user', text: shownBrief(part.brief), at, by: sent.from, job: sent.job, part: part.id, key: briefKey(sent.job, part.id) })
  }
}

function senderId(task: DelegatedTask, m: TeamMember): string {
  const source = m.givenBy ? task.team?.members.find(one => one.id === m.givenBy!.part) : undefined
  return m.askedBy ?? source?.botId ?? task.botId
}

export async function notePartEnd(paths: VaultPaths, task: DelegatedTask, id: string, roomOf: (m: TeamMember) => SentWho | undefined): Promise<void> {
  const members = task.team?.members ?? []
  const mine = members.find(one => one.id === id)
  if (!mine || mine.state === 'hired' || mine.state === 'working' || mine.state === 'reviewing') return
  const to = roomOf(mine)
  const from = senderId(task, mine)
  const siblings = members.filter(one => senderId(task, one) === from && (roomOf(one)?.id ?? '') === (to?.id ?? '') && (to ? true : !roomOf(one)))
  const state = sentState(siblings.map(partView))
  const key = markerKey(task.id, to?.id)
  const kept = await keptTurn(paths, from, key)
  if (kept?.sent) {
    await replaceBotTurn(paths, from, key, { ...kept, sent: { ...kept.sent, parts: siblings.map(one => one.id), state, ...(to ? { to } : { helpers: siblings.length }) } })
  }
  const text = to ? handBackText(mine) : ''
  if (!to || !text) return
  await appendBotTurn(paths, to.id, { role: 'assistant', text, at: mine.finishedAt ?? new Date().toISOString(), job: task.id, part: mine.id, key: backKey(task.id, mine.id) })
}
