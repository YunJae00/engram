export function stallWatch(control: AbortController, startMs: number, stallMs: number, held: () => boolean): { dispatched(): void; started(): void; progressed(): void; sync(): void; release(): void; reason(): 'never-started' | 'stalled' | undefined } {
  let reason: 'never-started' | 'stalled' | undefined
  let phase: 'preparing' | 'dispatching' | 'accepted' | 'active' = 'preparing'
  let paused = held()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expire = (): void => {
    sync()
    if (paused || control.signal.aborted || reason) return
    reason = phase === 'active' ? 'stalled' : 'never-started'
    control.abort()
  }
  const arm = (): void => {
    clearTimeout(timer)
    if (!paused && !control.signal.aborted && !reason && phase !== 'dispatching') timer = setTimeout(expire, phase === 'active' ? stallMs : startMs)
  }
  const sync = (): void => {
    if (control.signal.aborted || reason) return
    const waiting = held()
    if (waiting === paused) return
    paused = waiting
    arm()
  }
  arm()
  const poll = setInterval(sync, 50)
  const release = (): void => { clearTimeout(timer); clearInterval(poll) }
  control.signal.addEventListener('abort', release, { once: true })
  return {
    dispatched() { if (control.signal.aborted || reason) return; phase = 'dispatching'; arm() },
    started() { if (control.signal.aborted || reason || phase === 'active') return; phase = 'accepted'; arm() },
    progressed() { if (control.signal.aborted || reason) return; phase = 'active'; arm() },
    sync,
    release,
    reason: () => reason,
  }
}
