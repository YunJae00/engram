import { appendBotTurn, classifyEngineError, EngineCallError, readBotTranscript, type DelegatedTask, type VaultPaths } from 'core'
import type { EngramEvent } from '../shared/types.js'
import { signInMessage, usageLimitMessage } from './usage-limit.js'
import { closingLines } from './locale/closing-lines.js'

export type ClosingLang = 'en' | 'ko'
type Turn = { role: string; text: string }

export const ENDED_LOG = 'The turn ended without an answer.'
export const isKorean = (text = ''): boolean => /[가-힣]/.test(text)
function unfinishedLine(task: DelegatedTask | undefined, korean: boolean): string {
  const lines = korean ? closingLines.ko : closingLines.en
  const parts = task?.team?.members.filter(m => m.unfinished && m.state !== 'released') ?? []
  if (!parts.length) return lines.general
  const what = parts.map(m => {
    const reason = m.ended === 'error' ? lines.error : m.ended === 'never-started' ? lines.neverStarted : m.ended === 'stalled' ? lines.stalled : m.ended === 'timed-out' ? lines.timedOut : lines.noResult
    return `${m.givenOver ?? m.role}: ${reason}`
  }).join(' ')
  const later = parts.some(m => m.givenOver) ? lines.reassigned : parts.some(m => (m.attempts ?? 0) > 1) ? lines.retried : ''
  return `${what}${later ? ` ${later}` : ''}${parts.some(m => m.then) ? ` ${lines.next}` : ''}`
}

export function closingLang(transcript: readonly Turn[], goal: string): ClosingLang {
  const asked = [...transcript].reverse().find(turn => turn.role === 'user')?.text
  return isKorean(asked ?? goal) ? 'ko' : 'en'
}

export async function closeTask(paths: VaultPaths, broadcast: (event: EngramEvent) => void, end: { task?: DelegatedTask; channel?: string; error?: unknown; goal?: string }): Promise<void> {
  const { task, channel, error, goal = task?.goal ?? '' } = end
  if (!channel || (error === undefined && task?.state !== 'failed')) return
  const botId = task?.botId ?? (channel.startsWith('bot-') ? channel.slice(4) : undefined)
  const transcript = botId ? await readBotTranscript(paths, botId).catch(() => []) : []
  const korean = closingLang(transcript, goal) === 'ko'
  const kind = error === undefined ? undefined : error instanceof EngineCallError ? error.kind : classifyEngineError(error instanceof Error ? error.message : String(error))
  const blocked = kind === 'auth' || kind === 'quota'
  const message = kind === 'auth' ? signInMessage(korean) : kind === 'quota' ? usageLimitMessage(korean) : unfinishedLine(task, korean)
  if (botId) await appendBotTurn(paths, botId, { role: 'assistant', text: message, at: new Date().toISOString(), ...(blocked ? { error: true, errorKind: kind } : {}) })
  if (blocked) broadcast({ type: 'chat:error', channel, message, kind })
  else broadcast({ type: 'chat:done', channel, text: message })
}
