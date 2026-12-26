import { useLeaving } from '../lib/useLeaving.js'
import type { Activity } from '../lib/sentTurn.js'

export function ActivityLine({ now }: { now: Activity | null }) {
  const [, line] = useLeaving<HTMLParagraphElement>('--motion')
  return <div className="activity-slot">
    {now && <p ref={line} className="activity-line" data-testid="bots-typing" role="status">
      <span className="activity-dots" aria-hidden="true"><i /><i /><i /></span>
      {now.names && <b className="activity-names" data-testid="activity-names">{now.names}</b>}{' '}
      <span className="activity-label" data-testid="activity-label">{now.label}</span>
    </p>}
  </div>
}
