import { appendBotTurn, withoutSecrets, type VaultPaths } from 'core'
import type { EngramEvent } from '../shared/types.js'
import { asides, turnGoals } from './turn-state.js'
import { broadcast } from './engine-health.js'
import { flog } from './flog.js'

const work = new Map<string, string[]>()
const since = new Map<string, string>()
export const shownAt = (channel: string): string => since.get(channel) ?? new Date().toISOString()
const secretSource = (channel: string): string => [turnGoals.get(channel) ?? '', ...(asides.get(channel) ?? []).map(turn => turn.text)].join('\n')
export function progressWork(channel: string): string[] {
  return (work.get(channel) ?? []).map(line => withoutSecrets(line, `${line}\n${secretSource(channel)}`))
}
export function finishProgress(channel: string, text: string): string {
  return withoutSecrets(text, secretSource(channel))
}

export async function stopTurn(paths: VaultPaths, channel: string, line: string): Promise<void> {
  broadcast({ type: 'chat:token', channel, text: '', reset: true })
  if (channel.startsWith('bot-')) await appendBotTurn(paths, channel.slice(4), { role: 'assistant', text: line, at: new Date().toISOString() }).catch(error => flog('chat-stop', error))
  broadcast({ type: 'chat:done', channel, text: line })
}

export function conversationProgress(paths: VaultPaths) {
  work.clear()
  since.clear()
  const pending = new Map<string, string>()
  const flush = (channel: string): Promise<void> => {
    const text = pending.get(channel), shownAt = since.get(channel)
    pending.delete(channel); since.delete(channel)
    if (!text?.trim()) return Promise.resolve()
    const lines = progressWork(channel)
    work.delete(channel)
    return appendBotTurn(paths, channel.slice(4), {
      work: lines, role: 'assistant', text: withoutSecrets(text, `${text}\n${secretSource(channel)}`), progress: true, at: shownAt ?? new Date().toISOString(),
    }).catch(error => flog('conversation-progress', error))
  }
  return {
    flush,
    observe(event: EngramEvent): void {
      if (!('channel' in event) || !event.channel?.startsWith('bot-') || ('by' in event && event.by)) return
      const channel = event.channel
      if (event.type === 'chat:token') {
        if (event.reset) {
          if (event.drop) { pending.delete(channel); since.delete(channel) }
          else void flush(channel)
        } else { if (!pending.get(channel)) since.set(channel, new Date().toISOString()); pending.set(channel, (pending.get(channel) ?? '') + event.text) }
      } else if (event.type === 'bot:step') {
        if (pending.get(channel)?.trim()) broadcast({ type: 'chat:token', channel, text: '', reset: true })
        if (!/^\s*<- /.test(event.line)) work.set(channel, [...(work.get(channel) ?? []).slice(-63), event.line])
      } else if (event.type === 'chat:done' || event.type === 'chat:error') {
        if (event.type === 'chat:error' || !event.text) void flush(channel)
        pending.delete(channel); since.delete(channel); work.delete(channel)
      }
    },
  }
}
