import { useState, type ReactNode } from 'react'

export function ActivityLine({ label, face }: { label: string; face?: ReactNode }) {
  const [shown, setShown] = useState({ label, swapped: false })
  if (shown.label !== label) setShown({ label, swapped: true })
  return <div className="activity-line" data-testid="bots-typing" role="status">
    {face}
    <span key={label} className="activity-label" data-motion={shown.swapped ? 'swap' : undefined} data-testid="activity-label">{label}</span>
  </div>
}
