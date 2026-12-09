import { Plus, Search, Settings, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ListRow, ListRows, ListSection } from 'core'
import type { EngramEvent } from '../../../shared/types.js'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { Avatar, avatarImage } from '../components/Avatar.js'
import { rowTime } from './time.js'
import { AddFriendSheet, ProfileSheet } from './Sheets.js'
import { RowLine } from './RowLine.js'
import { isNewBotShortcut } from '../lib/newBotShortcut.js'

const RELOAD_ON = new Set<EngramEvent['type']>(['room:changed', 'bots:changed', 'chat:done', 'chat:error', 'bot:working', 'bot:quick', 'bot:scheduled', 'tasks:changed'])
const RELOAD_MS = 250

export function matches(row: ListRow, query: string): boolean {
  const q = query.trim().toLocaleLowerCase()
  return !q || row.name.toLocaleLowerCase().includes(q) || row.line.toLocaleLowerCase().includes(q)
}

export function useListRows(): ListRows | null {
  const [rows, setRows] = useState<ListRows | null>(null)
  useEffect(() => {
    let alive = true, timer: number | undefined
    const load = () => void api.roomsList().then(next => { if (alive) setRows(next) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => {
      if (!RELOAD_ON.has(event.type)) return
      window.clearTimeout(timer)
      timer = window.setTimeout(load, RELOAD_MS)
    })
    window.addEventListener('focus', load)
    return () => { alive = false; off(); window.clearTimeout(timer); window.removeEventListener('focus', load) }
  }, [])
  return rows
}

function Row({ row, onOpen, onProfile }: { row: ListRow; onOpen(row: ListRow): void; onProfile(row: ListRow): void }) {
  return <li className="list-row" data-testid={`list-row-${row.room}`} data-kind={row.kind}>
    <button className="list-row-main" onClick={() => onOpen(row)} onContextMenu={event => { event.preventDefault(); onProfile(row) }} aria-label={row.unread ? `${row.name}, ${t('list.unread', { n: row.unread })}` : row.name}>
      <span className="list-row-face" onClick={event => { event.stopPropagation(); onProfile(row) }}><Avatar name={row.name} seed={row.room} image={avatarImage(row.avatar)} size={40} />{row.kind === 'friend' && <i className="list-dot" data-on={row.connected || undefined} />}</span>
      <span className="list-row-text">
        <span className="list-row-name">{row.name}</span>
        <span className="list-row-line" data-working={row.working || undefined}><RowLine row={row} /></span>
      </span>
      <span className="list-row-side">
        <time className="list-row-time">{rowTime(row.at)}</time>
        {row.unread > 0 && <span className="list-badge" data-testid="list-unread">{row.unread > 99 ? '99+' : row.unread}</span>}
      </span>
    </button>
  </li>
}

function Section({ section, rows, onOpen, onProfile }: { section: ListSection; rows: ListRow[]; onOpen(row: ListRow): void; onProfile(row: ListRow): void }) {
  const title = section.owner === undefined ? t('list.mine') : t('list.friendBots', { owner: section.owner })
  return <section className="list-section" data-testid={section.owner === undefined ? 'list-section-mine' : 'list-section-friend'} aria-label={title}>
    <h2 className="list-section-head">{title}{section.owner !== undefined && <i className="list-dot" data-on={section.connected || undefined} />}</h2>
    <ul className="list-rows">{rows.map(row => <Row key={row.room} row={row} onOpen={onOpen} onProfile={onProfile} />)}</ul>
  </section>
}

function PlusMenu({ onFriend, onBot, onClose }: { onFriend(): void; onBot(): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    box.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const away = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) onClose() }
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [onClose])
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...box.current?.querySelectorAll<HTMLButtonElement>('button') ?? []], at = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Escape') { event.preventDefault(); onClose() }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus() }
  }
  return <div ref={box} className="list-menu" role="menu" data-testid="list-plus-menu" onKeyDown={keys}>
    <button role="menuitem" data-testid="list-add-friend" onClick={onFriend}>{t('list.addFriend')}</button>
    <button role="menuitem" data-testid="list-new-bot" onClick={onBot}>{t('list.newBot')}</button>
  </div>
}

export function ListWindow(props: { onSettings(): void; personName: string }) {
  return <ListBody rows={useListRows()} {...props} />
}

export function ListBody({ rows, onSettings, personName }: { rows: ListRows | null; onSettings(): void; personName: string }) {
  const [tab, setTab] = useState<'people' | 'chats'>('people')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [menu, setMenu] = useState(false)
  const [sheet, setSheet] = useState<'friend' | ListRow | null>(null)
  const me = personName.trim() || t('list.me')
  const open = (row: ListRow) => void api.roomOpen(row.room)
  const newBot = async () => {
    setMenu(false)
    const bot = await api.botCreate({ name: t('list.newBot') })
    await api.roomOpen(bot.id)
  }
  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent) => { if (isNewBotShortcut(event)) { event.preventDefault(); void newBot() } }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const people = rows?.people.map(section => ({ section, rows: section.rows.filter(row => matches(row, query)) })).filter(one => one.rows.length > 0 || (!query && one.section.owner === undefined)) ?? []
  const chats = rows?.chats.filter(row => matches(row, query)) ?? []
  const friendless = rows !== null && rows.people.length === 1
  return <div className="list-window" data-testid="list-window">
    <header className="list-head">
      <div className="list-tools">
        {searching
          ? <label className="list-search"><Search size={14} aria-hidden /><input autoFocus data-testid="list-search" placeholder={t('list.search')} aria-label={t('list.search')} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) { setQuery(''); setSearching(false) } }} /><button className="list-icon small" aria-label={t('list.close')} onClick={() => { setQuery(''); setSearching(false) }}><X size={12} aria-hidden /></button></label>
          : <button className="list-icon" data-testid="list-search-open" aria-label={t('list.search')} title={t('list.search')} onClick={() => setSearching(true)}><Search size={17} aria-hidden /></button>}
        <span className="list-anchor">
          <button className="list-icon" data-testid="list-plus" aria-label={t('list.add')} title={t('list.add')} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(value => !value)}><Plus size={19} aria-hidden /></button>
          {menu && <PlusMenu onClose={() => setMenu(false)} onFriend={() => { setMenu(false); setSheet('friend') }} onBot={() => void newBot()} />}
        </span>
      </div>
      <div className="list-me" data-testid="list-profile">
        <Avatar name={me} seed={me} size={72} />
        <strong>{me}</strong>
      </div>
      <div className="list-tabs" role="tablist">
        {(['people', 'chats'] as const).map(one => <button key={one} role="tab" aria-selected={tab === one} data-testid={`list-tab-${one}`} onClick={() => setTab(one)}>{t(one === 'people' ? 'list.tabPeople' : 'list.tabChats')}</button>)}
      </div>
    </header>
    <div className="list-body" role="tabpanel">
      {tab === 'people'
        ? <>
          {people.map(one => <Section key={one.section.friend ?? ''} section={one.section} rows={one.rows} onOpen={open} onProfile={setSheet} />)}
          {friendless && !query && <div className="list-empty" data-testid="list-no-friends"><p>{t('list.noFriends')}</p><button className="list-pill" onClick={() => setSheet('friend')}>{t('list.addFriend')}</button></div>}
        </>
        : chats.length ? <ul className="list-rows list-chats" data-testid="list-chats">{chats.map(row => <Row key={row.room} row={row} onOpen={open} onProfile={setSheet} />)}</ul>
          : <p className="list-empty">{query ? t('list.noMatches') : t('list.noChats')}</p>}
      {query && tab === 'people' && people.every(one => !one.rows.length) && <p className="list-empty">{t('list.noMatches')}</p>}
    </div>
    <footer className="list-foot">
      <Avatar name={me} seed={me} size={28} />
      <button className="list-icon" data-testid="list-settings" aria-label={t('list.settings')} title={t('list.settings')} onClick={onSettings}><Settings size={17} aria-hidden /></button>
    </footer>
    {sheet === 'friend' && <AddFriendSheet onClose={() => setSheet(null)} />}
    {sheet && sheet !== 'friend' && <ProfileSheet row={sheet} onClose={() => setSheet(null)} onChat={() => { open(sheet); setSheet(null) }} />}
  </div>
}
