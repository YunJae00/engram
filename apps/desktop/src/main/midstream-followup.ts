interface Said { text: string; taken(read: boolean): void }
const reading = new Set<string>()
const waiting = new Map<string, Said[]>()
const listeners = new Map<string, Set<() => void>>()
const notes = new Map<string, string[]>()

export const readingFollowUps = (channel: string): boolean => reading.has(channel)

export const followUpsWaiting = (channel: string): boolean => !!waiting.get(channel)?.length

export function openFollowUps(channel: string): void { reading.add(channel) }

export function leaveNote(channel: string, text: string): boolean {
  if (!reading.has(channel)) return false
  notes.set(channel, [...(notes.get(channel) ?? []), text])
  return true
}

export function takeNotes(channel: string): string[] {
  const left = notes.get(channel) ?? []
  notes.delete(channel)
  return left
}

export function closeFollowUps(channel: string): void {
  reading.delete(channel)
  notes.delete(channel)
  settle(channel, false)
}

export function followUp(channel: string, text: string): Promise<boolean> {
  if (!reading.has(channel)) return Promise.resolve(false)
  return new Promise(taken => {
    waiting.set(channel, [...(waiting.get(channel) ?? []), { text, taken }])
    for (const wake of [...(listeners.get(channel) ?? [])]) wake()
  })
}

export function takeFollowUps(channel: string): string[] {
  const said = waiting.get(channel) ?? []
  waiting.delete(channel)
  for (const one of said) one.taken(true)
  return said.map(one => one.text)
}

export function followUpSaid(channel: string, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (waiting.get(channel)?.length) return resolve()
    const mine = listeners.get(channel) ?? new Set<() => void>()
    const wake = (): void => { mine.delete(wake); if (!mine.size) listeners.delete(channel); if (!signal.aborted) resolve() }
    listeners.set(channel, mine.add(wake))
    signal.addEventListener('abort', wake, { once: true })
  })
}

export function dropFollowUps(channel?: string): void {
  for (const one of channel === undefined ? [...waiting.keys()] : [channel]) settle(one, false)
}

function settle(channel: string, read: boolean): void {
  const said = waiting.get(channel) ?? []
  waiting.delete(channel)
  for (const one of said) one.taken(read)
}
