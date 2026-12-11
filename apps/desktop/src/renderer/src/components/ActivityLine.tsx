import { useState } from 'react'

export function ActivityLine({ label }: { label: string }) {
  const [shown, setShown] = useState({ label, swapped: false })
  if (shown.label !== label) setShown({ label, swapped: true })
  return <div className="activity-line" data-testid="bots-typing" role="status">
    <span className="bubble-dots" aria-hidden><i /><i /><i /></span>
    <span key={label} className="activity-label" data-motion={shown.swapped ? 'swap' : undefined} data-testid="activity-label">{label}</span>
  </div>
}
