import type { ReactNode } from 'react'

export function SettingsGroup({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return <section className="settings-section" aria-label={title} data-testid={testId}>
    <h3 className="settings-section-title">{title}</h3>
    <div className="settings-card">{children}</div>
  </section>
}

export function SettingsItem({ title, description, htmlFor, children, testId, below }: {
  title: ReactNode
  description?: ReactNode
  htmlFor?: string
  children?: ReactNode
  testId?: string
  below?: ReactNode
}) {
  const Title = htmlFor ? 'label' : 'span'
  return <div className="settings-item" data-testid={testId}>
    <div className="settings-item-row">
      <span className="settings-item-text">
        <Title className="settings-item-title" htmlFor={htmlFor}>{title}</Title>
        {description && <small className="settings-item-description">{description}</small>}
      </span>
      {children && <span className="settings-item-control">{children}</span>}
    </div>
    {below && <div className="settings-item-below">{below}</div>}
  </div>
}

export function Keys({ keys }: { keys: readonly string[] }) {
  return <span className="settings-keys">{keys.map((key) => <kbd key={key}>{key}</kbd>)}</span>
}
