import { roomOfChannel } from '../shared/place.js'
import { followUpSaid } from './midstream-followup.js'

const heard = new Map<string, Set<() => void>>()

export function voiceOnset(room: string): void {
  for (const [channel, wakes] of [...heard]) if (!channel.includes('~') && roomOfChannel(channel) === room) for (const wake of [...wakes]) wake()
}

function onsetHeard(channel: string, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const mine = heard.get(channel) ?? new Set<() => void>()
    const wake = (): void => { mine.delete(wake); if (!mine.size) heard.delete(channel); if (!signal.aborted) resolve() }
    heard.set(channel, mine.add(wake))
    signal.addEventListener('abort', wake, { once: true })
  })
}

export const personSpoke = (channel: string, signal: AbortSignal): Promise<void> => Promise.race([followUpSaid(channel, signal), onsetHeard(channel, signal)])
