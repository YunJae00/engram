import { roomOfChannel } from '../shared/place.js'
import { appendBotTurn, newTurnId, withoutSecrets, type VaultPaths } from 'core'
import type { EngramEvent } from '../shared/types.js'
import { asides, turnGoals } from './turn-state.js'
import { broadcast } from './engine-health.js'
import { flog } from './flog.js'

const work = new Map<string, string[]>()
const since = new Map<string, string>()
export const shownAt = (channel: string): string => since.get(channel) ?? new Date().toISOString()
export const saidSoFar = (channel: string): string => [turnGoals.get(channel) ?? '', ...(asides.get(channel) ?? []).map(turn => turn.text)].join('\n')
export function progressWork(channel: string): string[] {
  return (work.get(channel) ?? []).map(line => withoutSecrets(line, `${line}\n${saidSoFar(channel)}`))
}
export function finishProgress(channel: string, text: string): string {
  return withoutSecrets(text, saidSoFar(channel))
}

export async function stopTurn(paths: VaultPaths, channel: string, line: string): Promise<boolean> {
  const id = newTurnId(), room = roomOfChannel(channel), bot = room !== undefined
  const stored = !room || await appendBotTurn(paths, room, { id, role: 'assistant', text: line, at: new Date().toISOString() }).then(() => true, error => { flog('chat-stop', error); return false })
  broadcast({ type: 'chat:done', channel, text: line, ...(bot && stored ? { stop: id } : {}) })
  return stored
}

export function conversationProgress() {
  work.clear()
  since.clear()
  const said = new Set<string>()
  return {
    observe(event: EngramEvent): void {
      if (!('channel' in event) || !event.channel?.startsWith('bot-')) return
      const channel = event.channel
      if (event.type === 'chat:done' || event.type === 'chat:error') { said.delete(channel); since.delete(channel); work.delete(channel); return }
      if ('by' in event && event.by) return
      if (event.type === 'chat:token') {
        if (event.reset) { said.delete(channel); since.delete(channel) }
        else if (event.text.trim() && !said.has(channel)) { said.add(channel); since.set(channel, new Date().toISOString()) }
      } else if (event.type === 'chat:first') {
        said.delete(channel); since.delete(channel)
      } else if (event.type === 'bot:step') {
        if (!/^\s*<- /.test(event.line)) work.set(channel, [...(work.get(channel) ?? []).slice(-63), withoutSecrets(event.line, saidSoFar(channel))])
      }
    },
  }
}
