import { appendBotTurn, EngineCallError, jobParts, partActor, partAttribution, readBotTranscript, type DelegatedTask, type VaultPaths } from 'core'
import type { EngramEvent } from '../shared/types.js'
import { signInMessage, usageLimitMessage } from './usage-limit.js'
import { stopLine } from './locale/stop-words.js'
import { taskLimitLine } from './locale/task-limit.js'

export type ClosingLang = 'en' | 'ko'
type Turn = { role: string; text: string }

export const ENDED_LOG = 'The turn ended without an answer.'
export const isKorean = (text = ''): boolean => /[가-힣]/.test(text)
export function closingLang(transcript: readonly Turn[], goal: string): ClosingLang {
  const asked = [...transcript].reverse().find(turn => turn.role === 'user')?.text
  return isKorean(asked ?? goal) ? 'ko' : 'en'
}

declare const closingOrigin: unique symbol
export type ClosingText = { readonly [closingOrigin]: true; kind: 'model' | 'stop' | 'auth' | 'quota' | 'task-limit'; text: string }
export const modelClosing = (text: string): ClosingText | undefined => text.trim() ? { kind: 'model', text } as ClosingText : undefined
export const fixedClosing = (kind: Exclude<ClosingText['kind'], 'model'>, korean: boolean): ClosingText => ({ kind, text: kind === 'stop' ? stopLine(korean) : kind === 'auth' ? signInMessage(korean) : kind === 'quota' ? usageLimitMessage(korean) : taskLimitLine(korean) }) as ClosingText
export const deliverClosingText = (selected: ClosingText, save: (answer: ClosingText) => Promise<void>): Promise<void> => save(selected)
export const closingCredits = (task: DelegatedTask, korean: boolean): string[] => [...new Set(jobParts(task).filter(part => !part.told).flatMap(part => {
  const actors = partAttribution(part).actors
  return actors.map(actor => actor === 'helper' ? partActor(part, korean) : actor)
}))]

export async function closeTask(paths: VaultPaths, broadcast: (event: EngramEvent) => void, end: { task?: DelegatedTask; channel?: string; error?: unknown; goal?: string }): Promise<void> {
  const { task, channel, error, goal = task?.goal ?? '' } = end
  if (!channel) return
  const botId = task?.botId ?? (channel.startsWith('bot-') ? channel.slice(4) : undefined)
  const transcript = botId ? await readBotTranscript(paths, botId).catch(() => []) : []
  const korean = closingLang(transcript, goal) === 'ko'
  const kind = error instanceof EngineCallError ? error.kind : undefined
  if (kind !== 'auth' && kind !== 'quota') return
  const selected = fixedClosing(kind, korean)
  const notice = selected.text
  let from = 0
  for (let i = 0; i < transcript.length; i++) if (transcript[i]?.role === 'user') from = i + 1
  if (transcript.slice(from).some(turn => turn.role === 'assistant' && turn.errorKind === kind && turn.error)) return
  if (botId) await deliverClosingText(selected, async answer => { await appendBotTurn(paths, botId, { role: 'assistant', text: answer.text, at: new Date().toISOString(), error: true, errorKind: kind }) })
  broadcast({ type: 'chat:error', channel, message: notice, kind })
}
