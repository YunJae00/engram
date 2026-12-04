import { useEffect } from 'react'
import { desktopError, stopComputerControl, useDesktopSession } from '../lib/desktopSession.js'

export function ComputerStatus() {
  const { control } = useDesktopSession()
  const active = Boolean(control && control.state !== 'idle')
  useEffect(() => {
    if (!active || (control?.state === 'paused' && !control.resumable)) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopImmediatePropagation()
      void stopComputerControl().catch((cause: unknown) => console.error(desktopError(cause)))
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [active, control?.state, control?.resumable])
  return null
}
