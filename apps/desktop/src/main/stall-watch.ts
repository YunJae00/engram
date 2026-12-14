export const PART_WATCH_MS = { start: 18_000, silence: 15_000 } as const
export type WatchEnd = 'never-started' | 'stalled'

export function stallWatch(limits: Readonly<{ start: number; silence: number }>, held: () => boolean, end: (reason: WatchEnd) => void): { heard(): void; release(): void } {
  let responded = false, over = false, timer: ReturnType<typeof setTimeout> | undefined
  const arm = (): void => {
    clearTimeout(timer)
    if (!over) timer = setTimeout(() => { if (held()) arm(); else end(responded ? 'stalled' : 'never-started') }, responded ? limits.silence : limits.start)
  }
  arm()
  return { heard: () => { responded = true; arm() }, release: () => { over = true; clearTimeout(timer) } }
}

export const settled = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => Promise.race([work, new Promise<never>((_, reject) => {
  if (signal.aborted) reject(new Error('aborted'))
  else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
})])
