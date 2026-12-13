import { appendBotTurn, EngineCallError, jobPart, partActor, partFate, readBotTranscript, type DelegatedTask, type TaskEndReason, type VaultPaths } from 'core'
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

export type { TaskEndReason } from 'core'

export function closingAnswer(reason: TaskEndReason, _task: DelegatedTask | undefined, korean: boolean, draft = ''): string | undefined {
  const written = draft.trim()
  const missing = (_task?.team?.members ?? []).filter(part => jobPart(part) && !part.told).map(part => {
    const fate = partFate(part)
    const actor = partActor(part, korean)
    return korean ? `${actor}: ${fate.as === 'found' ? '결과를 받았지만 전달하지 못했어요.' : '결과를 받지 못했어요.'}` : `${actor}: ${fate.as === 'found' ? 'the result was found but not delivered.' : 'no result was received.'}`
  })
  const recorded = missing.length ? missing.join('\n') : _task ? korean ? `“${_task.goal}” 요청은 끝내지 못했어요.` : `Could not finish “${_task.goal}”.` : undefined
  switch (reason) {
    case 'stopped': return stopLine(korean)
    case 'auth': return signInMessage(korean)
    case 'quota': return usageLimitMessage(korean)
    case 'token-cap':
    case 'turn-cap':
    case 'done':
    case 'failed':
    case 'never-started':
    case 'stalled':
    case 'error':
    case 'no-result':
    case 'timed-out':
    case 'unknown':
    case 'empty-closing-call':
    case 'closing-call-failed': return written || recorded
    default: { const unreachable: never = reason; return unreachable }
  }
}

export async function closeTask(paths: VaultPaths, broadcast: (event: EngramEvent) => void, end: { task?: DelegatedTask; channel?: string; error?: unknown; goal?: string }): Promise<void> {
  const { task, channel, error, goal = task?.goal ?? '' } = end
  if (!channel) return
  const botId = task?.botId ?? (channel.startsWith('bot-') ? channel.slice(4) : undefined)
  const transcript = botId ? await readBotTranscript(paths, botId).catch(() => []) : []
  const korean = closingLang(transcript, goal) === 'ko'
  const kind = error instanceof EngineCallError ? error.kind : undefined
  if (kind !== 'auth' && kind !== 'quota') return
  const notice = closingAnswer(kind, task, korean)!
  let from = 0
  for (let i = 0; i < transcript.length; i++) if (transcript[i]?.role === 'user') from = i + 1
  if (transcript.slice(from).some(turn => turn.role === 'assistant' && turn.errorKind === kind && turn.error)) return
  if (botId) await appendBotTurn(paths, botId, { role: 'assistant', text: notice, at: new Date().toISOString(), error: true, errorKind: kind })
  broadcast({ type: 'chat:error', channel, message: notice, kind })
}
