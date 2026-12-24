import { roomOfChannel } from '../shared/place.js'
import { followUpSaid } from './midstream-followup.js'

function roomSignal() {
  const waiting = new Map<string, Set<() => void>>()
  return {
    tell(room: string): void {
      for (const [channel, wakes] of [...waiting]) if (!channel.includes('~') && roomOfChannel(channel) === room) for (const wake of [...wakes]) wake()
    },
    wait(channel: string, signal: AbortSignal): Promise<void> {
      return new Promise(resolve => {
        const mine = waiting.get(channel) ?? new Set<() => void>()
        const wake = (): void => { mine.delete(wake); if (!mine.size) waiting.delete(channel); if (!signal.aborted) resolve() }
        waiting.set(channel, mine.add(wake))
        signal.addEventListener('abort', wake, { once: true })
      })
    },
  }
}

const sound = roomSignal(), words = roomSignal()

export const voiceOnset = sound.tell
export const voiceWords = words.tell
export const personSounded = sound.wait
export const personSpoke = (channel: string, signal: AbortSignal): Promise<void> => Promise.race([followUpSaid(channel, signal), words.wait(channel, signal)])
