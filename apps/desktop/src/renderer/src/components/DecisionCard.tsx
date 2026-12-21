import type { ReactNode } from 'react'

export function DecisionCard({ icon, label, title, sub, actions, children, testId, hint, role = 'region', entered }: {
  icon: ReactNode
  label: string
  title: ReactNode
  sub?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  testId?: string
  hint?: string
  role?: 'region' | 'status'
  entered: boolean
}) {
  return (
    <section className="decision-card" data-testid={testId} data-motion={entered ? 'enter' : undefined} role={role} aria-label={label}>
      <div className="decision-card-row">
        <span className="decision-card-icon" aria-hidden>{icon}</span>
        <span className="decision-card-text">
          <small className="decision-card-label">{label}</small>
          <span className="decision-card-title">{title}</span>
          {sub && <small className="decision-card-sub">{sub}</small>}
          {hint && <span className="decision-card-hint">{hint}</span>}
        </span>
        {actions && !children && <span className="decision-card-actions">{actions}</span>}
      </div>
      {children && <div className="decision-card-body">{children}</div>}
      {actions && children && <span className="decision-card-actions">{actions}</span>}
    </section>
  )
}
