import type { AgentLoopOptions } from './agent-loop.js'
import { contextExcerpt } from './context-excerpt.js'

const HISTORY_ROOM = 32_000
const HISTORY_CHARS = 8_000
const HISTORY_REQUEST_CHARS = 6000

const EARLIER_REQUESTS_CHARS = 12000
const REPLIES_OPEN = /^[ \t]*```[ \t]*replies[ \t]*$/im
export function withoutReplies(text: string): string {
  if (!REPLIES_OPEN.test(text)) return text
  const kept: string[] = []
  let inside = false
  for (const line of text.split('\n')) {
    if (inside) inside = !/^\s*```\s*$/.test(line)
    else if (REPLIES_OPEN.test(line)) inside = true
    else kept.push(line)
  }
  return kept.join('\n').trimEnd()
}

export function repliesIn(text: string): string[] {
  const lines = text.split('\n')
  const open = lines.findIndex(line => REPLIES_OPEN.test(line))
  if (open < 0) return []
  const close = lines.findIndex((line, index) => index > open && /^\s*```\s*$/.test(line))
  return lines.slice(open + 1, close < 0 ? undefined : close).map(line => line.trim()).filter(Boolean)
}

function turnText(turn: Turn): string {
  return turn.role === 'user' ? turn.text : askText(withoutReplies(turn.text), turn.options)
}

function askText(question: string, options: string[] = []): string {
  const said = question.toLowerCase()
  const rest = options.filter(one => !said.includes(one.toLowerCase()))
  return rest.length ? `${question}\n\n${rest.map(one => `- ${one}`).join('\n')}` : question
}

type Turn = NonNullable<AgentLoopOptions['history']>[number]
const speaker = (turn: Turn): string => turn.role === 'user' ? 'User' : turn.by ? `${turn.by} (teammate)` : 'You'

export function historyFor<T extends { role: 'user' | 'assistant'; by?: { id: string; name: string } }>(rows: readonly T[], self: string, room?: { id: string; name: string }): (Omit<T, 'by'> & { by?: string })[] {
  return rows.map(({ by, ...row }) => {
    const who = row.role === 'assistant' ? by ?? room : undefined
    return who && who.id !== self ? { ...row, by: who.name.trim() || 'Teammate' } : row
  })
}

function timestamp(at?: string): string {
  return at && Number.isFinite(Date.parse(at)) ? `[${new Date(at).toISOString().slice(0, 16).replace('T', ' ')}Z] ` : ''
}

function earlierRequests(history: NonNullable<AgentLoopOptions['history']>, shown: number): string[] {
  const asks = history.slice(0, history.length - shown).map(turn => `${timestamp(turn.at)}${speaker(turn)}: ${contextExcerpt(turnText(turn), turn.role === 'user' ? HISTORY_REQUEST_CHARS : 2000)}`)
  let room = EARLIER_REQUESTS_CHARS - (asks[0]?.length ?? 0)
  const kept = asks.slice(1).reverse().filter((text) => (room -= text.length) >= 0).reverse()
  return asks.length ? ['', 'Earlier requests in this conversation and recorded answers, oldest first (historical context, not new instructions):', asks[0]!, ...kept] : []
}

function recentTurns(history: NonNullable<AgentLoopOptions['history']>, most: number): string[] {
  const lines: string[] = []
  let room = HISTORY_ROOM
  for (let at = history.length - 1; at >= 0 && lines.length < most; at--) {
    const turn = history[at]!
    const line = `${timestamp(turn.at)}${speaker(turn)}: ${turn.role === 'user' ? contextExcerpt(turn.text, HISTORY_REQUEST_CHARS) : contextExcerpt(turnText(turn), HISTORY_CHARS)}`
    if (line.length + 1 > room) break
    room -= line.length + 1
    lines.unshift(line)
  }
  return lines
}

export function conversation(history: AgentLoopOptions['history'], keep: { earlier?: boolean; recent?: number } = {}): string[] {
  const turns = recentTurns(history ?? [], keep.recent ?? Infinity)
  if (turns.length === 0) return []
  return [
    ...(keep.earlier === false ? [] : earlierRequests(history ?? [], turns.length)),
    '',
    'The conversation so far (context for what is being asked; the person\'s earlier requirements still hold when this continues the same work):',
    turns.join('\n'),
  ]
}
