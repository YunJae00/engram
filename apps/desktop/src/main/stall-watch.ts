export function stallWatch(control: AbortController, startMs: number, stallMs: number, held: () => boolean): { started(): void; progressed(): void; sync(): void; release(): void; reason(): 'never-started' | 'stalled' | undefined } {
  let reason: 'never-started' | 'stalled' | undefined
  let started = false
  let paused = held()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expire = (): void => {
    sync()
    if (paused || control.signal.aborted || reason) return
    reason = started ? 'stalled' : 'never-started'
    control.abort()
  }
  const arm = (): void => { clearTimeout(timer); if (!paused && !control.signal.aborted && !reason) timer = setTimeout(expire, started ? stallMs : startMs) }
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
    started() { if (control.signal.aborted || reason) return; started = true; arm() },
    progressed() { if (control.signal.aborted || reason) return; arm() },
    sync,
    release,
    reason: () => reason,
  }
}
