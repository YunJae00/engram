export const PART_WATCH_LIMITS = { start: 15_000, silence: 25_000 } as const

type Phase = 'idle' | 'dispatching' | 'started' | 'progressing' | 'finished' | 'aborted'
type Event = 'dispatched' | 'started' | 'progressed' | 'finished' | 'abort'
const PHASES: Record<Phase, { limit: keyof typeof PART_WATCH_LIMITS | null; eventThatAdvances: readonly Event[] }> = {
  idle: { limit: 'start', eventThatAdvances: ['dispatched'] },
  dispatching: { limit: 'start', eventThatAdvances: ['dispatched', 'started', 'progressed'] },
  started: { limit: 'silence', eventThatAdvances: ['dispatched', 'progressed'] },
  progressing: { limit: 'silence', eventThatAdvances: ['dispatched', 'progressed'] },
  finished: { limit: null, eventThatAdvances: [] },
  aborted: { limit: null, eventThatAdvances: [] },
}

export function stallWatch(control: AbortController, limits: Readonly<{ start: number; silence: number }>, held: () => boolean): { dispatched(): void; started(): void; progressed(): void; sync(): void; release(): void; reason(): 'never-started' | 'stalled' | undefined; phase(): Phase; armed(): boolean } {
  let reason: 'never-started' | 'stalled' | undefined
  let phase: Phase = 'idle'
  let paused = held()
  let timer: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  const transition = (next: Phase): void => {
    clearTimeout(timer)
    timer = undefined
    phase = next
    const limit = PHASES[phase].limit
    if (!paused && limit && !control.signal.aborted) timer = setTimeout(() => {
      sync()
      if (paused || control.signal.aborted) return
      reason = phase === 'idle' || phase === 'dispatching' ? 'never-started' : 'stalled'
      control.abort()
    }, limits[limit])
    if (!limit && poll) { clearInterval(poll); poll = undefined }
  }
  const sync = (): void => {
    if (control.signal.aborted || PHASES[phase].limit === null) return
    const waiting = held()
    if (waiting !== paused) { paused = waiting; transition(phase) }
  }
  control.signal.addEventListener('abort', () => { if (phase !== 'finished') transition('aborted') }, { once: true })
  transition('idle')
  poll = setInterval(sync, 50)
  return {
    dispatched() { if (PHASES[phase].eventThatAdvances.includes('dispatched')) transition('dispatching') },
    started() { if (PHASES[phase].eventThatAdvances.includes('started')) transition('started') },
    progressed() { if (PHASES[phase].eventThatAdvances.includes('progressed')) transition('progressing') },
    sync,
    release() { if (phase !== 'aborted') transition('finished') },
    reason: () => reason,
    phase: () => phase,
    armed: () => timer !== undefined,
  }
}
