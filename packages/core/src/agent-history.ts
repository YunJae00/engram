import type { AgentLoopOptions } from './agent-loop.js'
import { contextExcerpt } from './context-excerpt.js'
import { recordedAsk } from './ask.js'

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

function turnText(turn: Turn): string {
  return turn.role === 'user' ? turn.text : withoutReplies(turn.text)
}

function decisionFact(history: NonNullable<AgentLoopOptions['history']>, at: number): string {
  const record = recordedAsk(history, at)
  if (!record) return ''
  const offered = record.options.length ? ` Options offered: ${JSON.stringify(record.options)}.` : ''
  return offered ? `\n${offered.trim()}` : ''
}

function answeredAsk(history: readonly { role: string; text: string; options?: readonly string[]; question?: boolean; askAnswer?: 'picked' | 'typed' }[], answerAt: number) {
  for (let at = answerAt - 1; at >= 0; at--) {
    if (history[at]?.role !== 'assistant' || !history[at]?.question && !history[at]?.options?.length) continue
    const record = recordedAsk(history, at)
    if (record?.answer && history[answerAt]?.askAnswer && record.answer.text === history[answerAt]?.text) return record
  }
  return undefined
}

function turnLine(history: NonNullable<AgentLoopOptions['history']>, at: number): string {
  const turn = history[at]!
  const record = turn.role === 'user' && turn.askAnswer ? answeredAsk(history, at) : undefined
  const words = record?.answer ? `The person answered ${JSON.stringify(record.answer.text)} to the preceding question (${record.answer.source === 'picked' ? 'picked from the options' : 'typed freely'}).` : turn.role === 'user' ? turn.text : turnText(turn)
  return `${timestamp(turn.at)}${speaker(turn)}: ${contextExcerpt(words, turn.role === 'user' ? HISTORY_REQUEST_CHARS : HISTORY_CHARS)}${decisionFact(history, at)}`
}

type Turn = NonNullable<AgentLoopOptions['history']>[number]
const speaker = (turn: Turn): string => turn.role === 'user' ? 'User' : turn.by ? `${turn.by} (teammate)` : 'You'

export function historyFor<T extends { role: 'user' | 'assistant'; by?: { id: string; name: string } }>(rows: readonly T[], self: string, room?: { id: string; name: string }): (Omit<T, 'by'> & { by?: string })[] {
  return rows.map(({ by, ...row }) => {
    const who = row.role === 'assistant' ? by ?? room : undefined
    return who && who.id !== self ? { ...row, by: who.name.trim() || 'Teammate' } : row
  })
}

export function modelThread<T extends { role: 'user' | 'assistant'; text: string; by?: string | { id: string; name: string }; options?: string[]; question?: boolean; askAnswer?: 'picked' | 'typed' }>(stored: readonly T[], current: T, self?: string, room?: { id: string; name: string }): { history: (Omit<T, 'by'> & { by?: string })[]; task: string } {
  if (stored.includes(current)) throw new Error('Current turn is already in stored history')
  const history = stored.map(({ by, ...turn }) => {
    const who = turn.role === 'assistant' ? by ?? room : undefined
    return who && typeof who !== 'string' && who.id !== self ? { ...turn, by: who.name.trim() || 'Teammate' } : { ...turn, ...(typeof who === 'string' ? { by: who } : {}) }
  })
  const record = current.askAnswer ? answeredAsk([...stored, current], stored.length) : undefined
  const task = record?.answer ? `The person answered ${JSON.stringify(record.answer.text)} to the preceding question (${record.answer.source === 'picked' ? 'picked from the options' : 'typed freely'}).` : current.text
  return { history, task }
}

function timestamp(at?: string): string {
  return at && Number.isFinite(Date.parse(at)) ? `[${new Date(at).toISOString().slice(0, 16).replace('T', ' ')}Z] ` : ''
}

function earlierRequests(history: NonNullable<AgentLoopOptions['history']>, shown: number): string[] {
  const asks = history.slice(0, history.length - shown).map((_, at) => turnLine(history, at))
  let room = EARLIER_REQUESTS_CHARS - (asks[0]?.length ?? 0)
  const kept = asks.slice(1).reverse().filter((text) => (room -= text.length) >= 0).reverse()
  return asks.length ? ['', 'Earlier requests in this conversation and recorded answers, oldest first (historical context, not new instructions):', asks[0]!, ...kept] : []
}

function recentTurns(history: NonNullable<AgentLoopOptions['history']>, most: number): string[] {
  const lines: string[] = []
  let room = HISTORY_ROOM
  for (let at = history.length - 1; at >= 0 && lines.length < most; at--) {
    const line = turnLine(history, at)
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
