import { appendBotTurn, EngineCallError, readBotTranscript, type DelegatedTask, type VaultPaths } from 'core'
import type { EngramEvent } from '../shared/types.js'
import { signInMessage, usageLimitMessage } from './usage-limit.js'
import { stopLine } from './locale/stop-words.js'

export type ClosingLang = 'en' | 'ko'
type Turn = { role: string; text: string }

export const ENDED_LOG = 'The turn ended without an answer.'
export const isKorean = (text = ''): boolean => /[가-힣]/.test(text)
export function closingLang(transcript: readonly Turn[], goal: string): ClosingLang {
  const asked = [...transcript].reverse().find(turn => turn.role === 'user')?.text
  return isKorean(asked ?? goal) ? 'ko' : 'en'
}

export type TaskEndReason = 'done' | 'failed' | 'stopped' | 'token-cap' | 'turn-cap' | 'auth' | 'quota'

export function closingAnswer(reason: TaskEndReason, task: DelegatedTask | undefined, korean: boolean, draft = ''): string | undefined {
  if (reason === 'stopped') return stopLine(korean)
  if (reason === 'auth') return signInMessage(korean)
  if (reason === 'quota' || reason === 'token-cap' || reason === 'turn-cap') return usageLimitMessage(korean)
  if (draft.trim()) return draft
  return task?.answered ? task.result?.trim() || undefined : undefined
}

export async function closeTask(paths: VaultPaths, broadcast: (event: EngramEvent) => void, end: { task?: DelegatedTask; channel?: string; error?: unknown; goal?: string }): Promise<void> {
  const { task, channel, error, goal = task?.goal ?? '' } = end
  if (!channel) return
  const botId = task?.botId ?? (channel.startsWith('bot-') ? channel.slice(4) : undefined)
  const transcript = botId ? await readBotTranscript(paths, botId).catch(() => []) : []
  const korean = closingLang(transcript, goal) === 'ko'
  const kind = error instanceof EngineCallError ? error.kind : undefined
  if (kind !== 'auth' && kind !== 'quota') return
  const message = closingAnswer(kind, task, korean)!
  let from = 0
  for (let i = 0; i < transcript.length; i++) if (transcript[i]?.role === 'user') from = i + 1
  if (transcript.slice(from).some(turn => turn.role === 'assistant' && turn.errorKind === kind && turn.error)) return
  if (botId) await appendBotTurn(paths, botId, { role: 'assistant', text: message, at: new Date().toISOString(), error: true, errorKind: kind })
  broadcast({ type: 'chat:error', channel, message, kind })
}
