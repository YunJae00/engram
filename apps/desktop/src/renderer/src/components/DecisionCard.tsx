import type { KeyboardEvent, ReactNode } from 'react'
import { useLeave } from './Leaving.js'

export function DecisionCard({ icon, label, title, sub, actions, children, tone = 'ask', testId, hint, role = 'region', entered, choice = false, onKeyDown }: {
  icon: ReactNode
  label: string
  title: ReactNode
  sub?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  tone?: 'ask' | 'info'
  testId?: string
  hint?: string
  role?: 'region' | 'status' | 'group'
  entered: boolean
  choice?: boolean
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void
}) {
  const leave = useLeave()
  return (
    <section className={`decision-card ${tone}${choice ? ' choice' : ''}`} data-testid={testId} data-motion={leave ? 'leave' : entered ? 'enter' : undefined} aria-hidden={leave ? true : undefined} title={hint} role={role} aria-label={label} onKeyDown={leave ? undefined : onKeyDown} onAnimationEnd={event => { if (leave && event.target === event.currentTarget) leave() }}>
      <div className="decision-card-row">
        <span className="decision-card-icon" aria-hidden>{icon}</span>
        <span className="decision-card-text">
          <small className="decision-card-label">{label}</small>
          <span className="decision-card-title">{title}</span>
          {sub && <small className="decision-card-sub">{sub}</small>}
        </span>
        {actions && !children && <span className="decision-card-actions">{actions}</span>}
      </div>
      {children && <div className="decision-card-body">{children}</div>}
      {actions && children && <span className="decision-card-actions">{actions}</span>}
    </section>
  )
}
