export function ActivityLine({ label }: { label: string }) {
  return <div className="activity-line" data-testid="bots-typing" role="status">
    <span className="bubble-dots" aria-hidden><i /><i /><i /></span>
    <span key={label} className="activity-label" data-testid="activity-label">{label}</span>
  </div>
}
