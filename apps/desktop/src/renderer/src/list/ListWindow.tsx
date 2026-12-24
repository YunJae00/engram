import { AudioLines, Plus, Search, Settings, Star, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type { ListRow, ListRows, ListSection } from 'core'
import type { EngramEvent } from '../../../shared/types.js'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { Avatar, avatarFace } from '../components/Avatar.js'
import { ScreenMark } from '../components/ScreenMark.js'
import { useScreenLanes } from '../lib/screenLanes.js'
import { rowTime } from './time.js'
import { AddFriendSheet, GroupSheet, MySheet, ProfileSheet } from './Sheets.js'
import { rowLabel, rowPreview, rowWaiting } from './rowLine.js'
import { botState, isStep, onScreen } from '../../../shared/bot-state.js'
import { listKey } from '../lib/listKey.js'
import { useLeaving } from '../lib/useLeaving.js'
import { useGlide } from './useGlide.js'
import { drawnOrder, sectionLeaving, useRowMotion, type Motion, type Moving } from './rowMotion.js'

const RELOAD_ON = new Set<EngramEvent['type']>(['room:changed', 'bots:changed', 'chat:done', 'chat:error', 'bot:working', 'bot:quick', 'bot:scheduled', 'bot:quiet', 'tasks:changed', 'inbox:changed', 'press:ask', 'routine:submit', 'agent:taken'])
const RELOAD_MS = 250

export function matches(row: ListRow, query: string): boolean {
  const q = query.trim().toLocaleLowerCase()
  return !q || row.name.toLocaleLowerCase().includes(q) || rowPreview(row).toLocaleLowerCase().includes(q)
}

export function useListRows(): ListRows | null {
  const [rows, setRows] = useState<ListRows | null>(null)
  useEffect(() => {
    let alive = true, timer: number | undefined
    const load = () => void api.roomsList().then(next => { if (alive) setRows(next) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => {
      if (!RELOAD_ON.has(event.type) && !(event.type === 'bot:step' && isStep(event.line))) return
      window.clearTimeout(timer)
      timer = window.setTimeout(load, RELOAD_MS)
    })
    const offCard = api.onPermissionCard(load)
    window.addEventListener('focus', load)
    return () => { alive = false; off(); offCard(); window.clearTimeout(timer); window.removeEventListener('focus', load) }
  }, [])
  return rows
}

const FOUND_LEAD = 8

function Found({ text, query, clipped }: { text: string; query: string; clipped?: boolean }) {
  const q = query.trim(), at = q ? text.toLocaleLowerCase().indexOf(q.toLocaleLowerCase()) : -1
  if (at < 0) return <>{text}</>
  const from = clipped && at > FOUND_LEAD * 2 ? text.lastIndexOf(' ', at - FOUND_LEAD) + 1 : 0
  return <>{from > 0 && '…'}{text.slice(from, at)}<mark>{text.slice(at, at + q.length)}</mark>{text.slice(at + q.length)}</>
}

interface RowActions { query: string; selected: string | null; avatars: Map<string, ListRow>; onPick(room: string): void; onDetach(room: string): void; onProfile(row: ListRow): void; onSettled(room: string): void }
interface Shown { room: string; row: ListRow; section?: ListSection }

const SLOTS = 3

export function GroupFace({ row, rows, size }: { row: ListRow; rows: ReadonlyMap<string, ListRow>; size: 20 | 40 }) {
  const members = row.members ?? [], slots = Math.min(members.length, SLOTS)
  const more = size === 40 && members.length > SLOTS ? members.length - SLOTS + 1 : 0
  return <span className="list-stack" data-size={size} data-slots={slots} data-testid="list-stack">{members.slice(0, more ? SLOTS - 1 : SLOTS).map(id => { const one = rows.get(id); return <Avatar key={id} name={one?.name ?? ''} seed={id} {...avatarFace(one?.avatar)} size={size === 20 ? 12 : 20} state={one && botState(one)} /> })}{more > 0 && <span className="list-stack-more">+{more}</span>}</span>
}

function Faces({ row, avatars }: { row: ListRow; avatars: Map<string, ListRow> }) {
  const screens = useScreenLanes()
  if (row.kind !== 'group') return <><Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={40} state={botState(row)} away={row.connected === false} />{row.kind === 'friend' && <i className="list-dot" data-on={row.connected || undefined} role="img" aria-label={t(row.connected ? 'list.online' : 'list.offline')} />}{row.kind === 'bot' && onScreen(screens, row.room) && <ScreenMark />}</>
  return <GroupFace row={row} rows={avatars} size={40} />
}

function Row({ row, motion, query, selected, avatars, onPick, onDetach, onProfile, onSettled }: { row: ListRow; motion: Motion | undefined } & RowActions) {
  const box = useRef<HTMLLIElement>(null)
  useEffect(() => {
    const node = box.current
    if (!motion || !node) return
    let live = true
    if (motion === 'enter') node.scrollIntoView({ block: 'nearest' })
    void Promise.all(node.getAnimations().map(one => one.finished)).then(() => { if (live) onSettled(row.room) }, () => undefined)
    return () => { live = false }
  }, [motion, row.room, onSettled])
  const click = (event: MouseEvent) => { if (event.metaKey || event.ctrlKey) onDetach(row.room); else onPick(row.room) }
  return <li ref={box} className="list-row" data-testid={`list-row-${row.room}`} data-kind={row.kind} data-motion={motion}>
    <button className="list-row-main" aria-current={selected === row.room || undefined} onClick={click} onDoubleClick={() => onDetach(row.room)} onContextMenu={event => { event.preventDefault(); onProfile(row) }} aria-label={rowLabel(row)} title={rowLabel(row)}>
      <span className="list-row-face" onClick={event => { event.stopPropagation(); if (row.kind !== 'group') onProfile(row) }}><Faces row={row} avatars={avatars} /></span>
      <span className="list-row-text">
        <span className="list-row-top">
          <span className="list-row-name"><Found text={row.name} query={query} /></span>
          {row.primary && <Star className="list-row-star" data-testid="list-primary" size={12} role="img" aria-label={t('list.lead')} />}
          <time className="list-row-time">{rowTime(row.at)}</time>
        </span>
        <span className="list-row-top">
          <span className="list-row-line" data-working={row.working || undefined} data-waiting={row.waiting || undefined} data-queued={row.queued || undefined}><Found text={query ? rowPreview(row) : rowWaiting(row) || rowPreview(row)} query={query} clipped /></span>
          {row.unread > 0 && <span className="list-badge" data-testid="list-unread">{row.unread > 99 ? '99+' : row.unread}</span>}
        </span>
      </span>
    </button>
  </li>
}

export const sectionKey = (section: ListSection): string => section.group ? '\ngroups' : section.friend ?? ''

function Section({ section, rows, ...actions }: { section: ListSection; rows: Moving<Shown>[] } & RowActions) {
  const title = section.group ? t('list.groups') : section.owner === undefined ? t('list.mine') : t('list.friendBots', { owner: section.owner })
  const leaving = sectionLeaving(rows)
  return <section className="list-section" data-testid={section.group ? 'list-section-group' : section.owner === undefined ? 'list-section-mine' : 'list-section-friend'} aria-label={title}>
    <h2 className="list-section-head" data-motion={leaving ? 'leave' : undefined}>{section.owner !== undefined && <i className="list-dot" data-on={section.connected || undefined} role="img" aria-label={t(section.connected ? 'list.online' : 'list.offline')} />}{title}</h2>
    <ul className="list-rows">{rows.map(one => <Row key={one.item.room} row={one.item.row} motion={one.motion} {...actions} />)}</ul>
  </section>
}

export function PlusMenu({ onGroup, onBot, onFriend, onClose }: { onGroup(): void; onBot(): void; onFriend(): void; onClose(): void }) {
  const [box, attach] = useLeaving<HTMLDivElement>('--motion-fast')
  useEffect(() => { box.current?.querySelector<HTMLButtonElement>('button')?.focus() }, [])
  useEffect(() => {
    const away = (event: globalThis.MouseEvent) => { if (!box.current?.contains(event.target as Node)) onClose() }
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [onClose])
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...box.current?.querySelectorAll<HTMLButtonElement>('button') ?? []], at = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus() }
  }
  return <div ref={attach} className="list-menu" role="menu" data-testid="list-plus-menu" onKeyDown={keys}>
    <button role="menuitem" data-testid="list-new-bot" onClick={onBot}>{t('list.newBot')}</button>
    <button role="menuitem" data-testid="list-new-group" onClick={onGroup}>{t('list.newGroup')}</button>
    <button role="menuitem" data-testid="list-add-friend" onClick={onFriend}>{t('list.addFriend')}</button>
  </div>
}

export interface ListProps { rows: ListRows | null; personName: string; selected: string | null; notices?: ReactNode; onPick(room: string): void; onDetach(room: string): void; onSettings(): void }

export function ListBody({ rows: latest, personName, selected, notices, onPick, onDetach, onSettings }: ListProps) {
  const [tab, setTab] = useState<'people' | 'chats'>('people')
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState(false)
  const [sheet, setShown] = useState<'friend' | 'me' | 'group' | ListRow | null>(null)
  const [held, setHeld] = useState<{ rows: ListRows | null } | null>(null)
  const rows = held ? held.rows : latest
  const root = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null), plus = useRef<HTMLButtonElement>(null), opener = useRef<HTMLElement | null>(null)
  const setSheet = (next: typeof sheet, from?: HTMLElement | null) => {
    if (next) opener.current = from ?? document.activeElement as HTMLElement | null
    else { const back = opener.current; window.requestAnimationFrame(() => { if (document.activeElement === document.body) back?.focus() }) }
    setShown(next)
  }
  const me = personName.trim() || t('list.me')
  const newBot = async () => {
    setMenu(false)
    setHeld({ rows })
    try { onPick((await api.botCreate({ name: t('list.newBot') })).id) } finally { setHeld(null) }
  }
  const travel = (event: KeyboardEvent<HTMLDivElement>) => {
    if (sheet || menu || event.nativeEvent.isComposing || event.keyCode === 229) return
    const items = [...root.current?.querySelectorAll<HTMLButtonElement>('.list-row-main') ?? []], at = items.indexOf(document.activeElement as HTMLButtonElement), typing = document.activeElement === search.current
    if (at < 0 && !typing) return
    if (event.key === 'ArrowDown') { event.preventDefault(); items[Math.min(at + 1, items.length - 1)]?.focus() }
    else if (event.key === 'ArrowUp') { event.preventDefault(); if (at > 0) items[at - 1]!.focus(); else search.current?.focus() }
    else if (event.key === 'Enter' && typing) { event.preventDefault(); items[0]?.click() }
    else if (event.key === 'Escape' && (query || typing)) { event.preventDefault(); setQuery(''); search.current?.blur() }
  }
  const people = rows?.people.map(section => ({ section, rows: section.rows.filter(row => matches(row, query)) })).filter(one => one.rows.length > 0 || (!query && one.section.owner === undefined)) ?? []
  const chats = rows?.chats.filter(row => matches(row, query)) ?? []
  const live: Shown[] = tab === 'people' ? people.flatMap(one => one.rows.map(row => ({ room: row.room, row, section: one.section }))) : chats.map(row => ({ room: row.room, row }))
  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent) => {
      const press = listKey(event)
      if (press?.to === 'new') { event.preventDefault(); void newBot() }
      else if (press?.to === 'search') { event.preventDefault(); search.current?.focus(); search.current?.select() }
      else if (press) {
        const at = live.findIndex(one => one.room === selected)
        const room = live[press.to === 'row' ? press.at : at < 0 ? (press.by > 0 ? 0 : live.length - 1) : at + press.by]?.room
        if (room) { event.preventDefault(); onPick(room) }
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const scope = rows ? `${tab}\n${query}` : ''
  const { rows: shownRows, settle } = useRowMotion(scope, live)
  useGlide(panel, scope, shownRows)
  const sections = drawnOrder(people.map(one => one.section), shownRows.flatMap(one => one.item.section ?? []), sectionKey)
  const mine = rows?.people[0]?.rows ?? []
  const actions: RowActions = { query, selected, avatars: new Map(mine.map(one => [one.room, one])), onPick, onDetach, onProfile: row => setSheet(row), onSettled: settle }
  const friends = rows?.people.filter(one => one.owner !== undefined).length ?? 0
  const friendless = rows !== null && friends === 0 && sections.every(one => one.owner === undefined)
  const shown = sheet && typeof sheet === 'object' ? rows?.people.flatMap(one => one.rows).find(one => one.room === sheet.room) ?? sheet : null
  return <div ref={root} className="list-window" data-testid="list-window" onKeyDown={travel}>
    <header className="list-head">
      <div className="list-tools">
        <label className="list-search">
          <Search size={15} aria-hidden />
          <input ref={search} data-testid="list-search" placeholder={t('list.search')} aria-label={t('list.search')} value={query} onChange={event => setQuery(event.target.value)} />
          {query && <button className="list-icon small" aria-label={t('list.close')} onClick={() => { setQuery(''); search.current?.focus() }}><X size={12} aria-hidden /></button>}
        </label>
        <span className="list-anchor">
          <button ref={plus} className="list-icon" data-testid="list-plus" aria-label={t('list.add')} title={t('list.add')} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(value => !value)}><Plus size={18} aria-hidden /></button>
          {menu && <PlusMenu onClose={() => { setMenu(false); plus.current?.focus() }} onGroup={() => { setMenu(false); setSheet('group', plus.current) }} onFriend={() => { setMenu(false); setSheet('friend', plus.current) }} onBot={() => void newBot()} />}
        </span>
      </div>
    </header>
    <div className="list-body">
      <div className="list-find">
        <div className="list-tabs" role="tablist">
          {(['people', 'chats'] as const).map(one => <button key={one} role="tab" aria-selected={tab === one} data-testid={`list-tab-${one}`} onClick={() => setTab(one)}>{t(one === 'people' ? 'list.tabPeople' : 'list.tabChats')}</button>)}
        </div>
      </div>
      {notices}
      <div ref={panel} className="list-panel" role="tabpanel">
      {tab === 'people'
        ? <>
          {sections.map(section => <Section key={sectionKey(section)} section={section} rows={shownRows.filter(one => one.item.section && sectionKey(one.item.section) === sectionKey(section))} {...actions} />)}
          {!query && friendless && <p className="list-empty list-foot-add" data-testid="list-no-friends">{t('list.noFriends')}</p>}
        </>
        : shownRows.length ? <ul className="list-rows list-chats" data-testid="list-chats">{shownRows.map(one => <Row key={one.item.room} row={one.item.row} motion={one.motion} {...actions} />)}</ul>
          : <p className="list-empty">{query ? t('list.noMatches') : t('list.noChats')}</p>}
      {query && tab === 'people' && people.every(one => !one.rows.length) && <p className="list-empty">{t('list.noMatches')}</p>}
      </div>
    </div>
    <footer className="list-foot">
      <button className="list-chip" data-testid="list-me" title={me} onClick={() => setSheet('me')}><Avatar name={me} seed={me} size={28} /><span className="list-chip-name">{me}</span></button>
      <button className="list-icon" data-testid="list-voice" aria-label={t('voice.open')} title={t('voice.open')} onClick={() => void api.toggleVoice()}><AudioLines size={17} aria-hidden /></button>
      <button className="list-icon" data-testid="list-settings" aria-label={t('list.settings')} title={t('list.settings')} onClick={onSettings}><Settings size={17} aria-hidden /></button>
    </footer>
    {sheet === 'friend' && <AddFriendSheet onClose={() => setSheet(null)} />}
    {sheet === 'me' && <MySheet name={me} bots={mine.length} friends={friends} onClose={() => setSheet(null)} />}
    {sheet === 'group' && <GroupSheet bots={mine} onClose={() => setSheet(null)} onMade={room => { setShown(null); onPick(room) }} />}
    {shown && <ProfileSheet row={shown} onClose={() => setSheet(null)} onChat={() => { onPick(shown.room); setSheet(null) }} />}
  </div>
}
