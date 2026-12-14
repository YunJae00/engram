export const PART_WATCH_MS = { start: 18_000, silence: 15_000 } as const
export type WatchEnd = 'never-started' | 'stalled'
type WatchPhase = 'dispatched' | 'responding'
const WATCH: Record<WatchPhase, { window: keyof typeof PART_WATCH_MS; end: WatchEnd }> = { dispatched: { window: 'start', end: 'never-started' }, responding: { window: 'silence', end: 'stalled' } }

export function stallWatch(limits: Readonly<Record<keyof typeof PART_WATCH_MS, number>>, held: () => boolean, end: (reason: WatchEnd) => void): { dispatched(): void; responded(): void; release(): void } {
  let phase: WatchPhase | 'waiting' | 'over' = 'waiting', timer: ReturnType<typeof setTimeout> | undefined
  const arm = (next: WatchPhase): void => {
    clearTimeout(timer)
    phase = next
    timer = setTimeout(() => { if (held()) arm(next); else end(WATCH[next].end) }, limits[WATCH[next].window])
  }
  return { dispatched: () => { if (phase === 'waiting') arm('dispatched') }, responded: () => { if (phase !== 'over') arm('responding') }, release: () => { phase = 'over'; clearTimeout(timer) } }
}

export const settled = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => Promise.race([work, new Promise<never>((_, reject) => {
  if (signal.aborted) reject(new Error('aborted'))
  else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
})])
