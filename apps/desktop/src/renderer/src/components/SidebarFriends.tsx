import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { t } from '../i18n.js'

type Row = Awaited<ReturnType<typeof api.roomsList>>[number]

export function SidebarFriends({ ready }: { ready: boolean }) {
  const [rows, setRows] = useState<Row[]>([])
  useEffect(() => {
    if (!ready) return
    let live = true
    const load = () => void api.roomsList().then(next => { if (live) setRows(next) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'room:changed' || event.type === 'tasks:changed') load() })
    return () => { live = false; off() }
  }, [ready])
  if (!rows.length) return null
  return <section className="sidebar-section" aria-label={t('sidebar.friends')} data-testid="sidebar-friends">
    <div className="sidebar-section-head sidebar-friend-title">{t('sidebar.friends')}</div>
    <ul className="sidebar-list">
      {rows.map(row => <li key={row.room} className="sidebar-item">
        <button className="sidebar-item-main" data-testid="sidebar-friend" onClick={() => void api.roomOpen(row.room)}>
          <span className={`sidebar-friend-dot${row.connected ? ' on' : ''}`} role="img" aria-label={t(row.connected ? 'friends.connected' : 'friends.away')} />
          <span>{row.name} <span className="sidebar-friend-owner">{row.owner}</span></span>
          {row.unread > 0 && <span className="sidebar-friend-unread" aria-label={t('friends.unread', { n: row.unread })}>{row.unread}</span>}
        </button>
      </li>)}
    </ul>
  </section>
}
