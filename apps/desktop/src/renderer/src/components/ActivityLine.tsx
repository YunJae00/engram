import { useState, type ReactNode } from 'react'

export function ActivityLine({ label, face }: { label: string; face?: ReactNode }) {
  const [shown, setShown] = useState({ label, gone: '', turn: 0 })
  if (shown.label !== label) setShown({ label, gone: shown.label, turn: shown.turn + 1 })
  return <div className="activity-line" data-testid="bots-typing" role="status">
    {face}
    <span className="activity-label" data-testid="activity-label">{label}{shown.gone && <span key={shown.turn} className="activity-gone" data-motion="swap" data-gone={shown.gone} aria-hidden="true" />}</span>
  </div>
}
