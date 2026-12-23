import { Check, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ListRow, SharedView } from 'core'
import type { FriendCodeDto, FriendSheetDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { t, uiLanguage, uiLocale, type StringKey } from '../i18n.js'
import { bubbleTime } from '../lib/timeDivider.js'
import { useLeaving } from '../lib/useLeaving.js'
import { useEscape } from '../lib/useEscape.js'
import { useDimmedTitleBar } from '../lib/useDimmedTitleBar.js'
import { Avatar, avatarFace } from '../components/Avatar.js'
import { BotAbout } from './BotAbout.js'
import { openFile } from '../lib/docTabs.js'
import { armAddedClose } from './addedClose.js'
import { elided, exchangeView, heard, refusalKey, type FriendExchange } from './friendExchange.js'
import { rowLine } from './rowLine.js'
import { groupPick } from './groupPick.js'

const COPIED_MS = 2000

function Sheet({ label, testId, onClose, children }: { label: string; testId: string; onClose(): void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [, scrim] = useLeaving<HTMLDivElement>('--motion')
  useEscape(onClose)
  useDimmedTitleBar()
  useEffect(() => { box.current?.focus() }, [])
  const trap = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return
    const stops = [...box.current?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, input, a[href]') ?? []], edge = event.shiftKey ? stops[0] : stops.at(-1)
    if (document.activeElement === edge || document.activeElement === box.current) { event.preventDefault(); (event.shiftKey ? stops.at(-1) : stops[0])?.focus() }
  }
  return <div ref={scrim} className="sheet-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div ref={box} className="sheet" role="dialog" aria-modal="true" aria-label={label} data-testid={testId} tabIndex={-1} onKeyDown={trap}>
      <button className="list-icon sheet-close" aria-label={t('list.close')} onClick={onClose}><X size={16} aria-hidden /></button>
      {children}
    </div>
  </div>
}

function useShared(room?: string): SharedView | null {
  const [view, setView] = useState<SharedView | null>(null)
  useEffect(() => { void api.friendShared(room).then(setView, () => setView({ items: [] })) }, [room])
  return view
}

function Shared({ title, rows, testId }: { title: string; rows: { key: string; name: string; note?: string }[]; testId: string }) {
  return <section className="shared" data-testid={testId}>
    <h3>{title}</h3>
    <ul>{rows.map(row => <li key={row.key}><span>{row.name}</span>{row.note && <span className="shared-note">{row.note}</span>}</li>)}</ul>
  </section>
}

function CanAsk({ row }: { row: ListRow }) {
  const view = useShared(row.room)
  if (!view) return null
  return <Shared title={t('shared.canAsk', { owner: row.owner ?? row.name })} testId="profile-can-ask" rows={[
    { key: 'work', name: t('shared.work'), note: t(view.work ? 'shared.on' : 'shared.off') },
    ...view.items.map(item => ({ key: item.title, name: item.title, ...item.ask ? { note: t('shared.askFirst') } : {} })),
    { key: 'bots', name: t('shared.sees'), note: view.bots?.join(', ') ?? '' },
  ]} />
}

function Mine() {
  const view = useShared()
  if (!view) return null
  return view.items.length
    ? <Shared title={t('shared.mine')} testId="my-shared" rows={view.items.map(item => ({ key: item.title, name: item.title, note: [item.to?.join(', ') ?? t('shared.all'), ...item.ask ? [t('shared.askFirst')] : [], new Date(item.at).toLocaleDateString(uiLocale(), { year: 'numeric', month: 'long', day: 'numeric' }), item.line].join(' · ') }))} />
    : <section className="shared" data-testid="my-shared"><h3>{t('shared.mine')}</h3><p className="shared-note">{t('shared.none')}</p></section>
}

export function ProfileSheet({ row, onClose, onChat }: { row: ListRow; onClose(): void; onChat(): void }) {
  const line = rowLine(row)
  return <Sheet label={t('list.profile')} testId="profile-sheet" onClose={onClose}>
    <div className="profile">
      <Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={72} />
      <h2 data-testid="profile-name">{row.name}</h2>
      {row.kind === 'friend'
        ? <>
          <p className="profile-line"><i className="list-dot" data-on={row.connected || undefined} />{t('list.friendBots', { owner: row.owner ?? '' })} · {t(row.connected ? 'list.online' : 'list.offline')}</p>
          <p className="profile-note" data-testid="profile-tells">{t(row.tells === false ? 'list.tellsNothing' : 'list.mayTell')}</p>
          <CanAsk row={row} />
        </>
        : <>
          <p className="profile-line">{t(row.primary ? 'list.lead' : 'list.teammate')}</p>
          {row.role && <p className="profile-note" data-testid="profile-role">{row.role}</p>}
          {line && <p className="profile-last">{line}</p>}
          {row.kind === 'bot' && <BotAbout id={row.room} onFile={href => { openFile(row.room, href); onChat() }} />}
        </>}
      <button className="list-pill tint" data-testid="profile-chat" onClick={onChat}>{t('list.chat')}</button>
    </div>
  </Sheet>
}

export function MySheet({ name, bots, friends, onClose }: { name: string; bots: number; friends: number; onClose(): void }) {
  const [known, setKnown] = useState<string[] | null>(null)
  useEffect(() => { void api.personKnown().then(setKnown, () => setKnown([])) }, [])
  return <Sheet label={t('list.profile')} testId="my-sheet" onClose={onClose}>
    <div className="profile">
      <Avatar name={name} seed={name} size={72} />
      <h2>{name}</h2>
      <p className="profile-line" data-testid="my-counts">{t('list.counts', { bots, friends })}</p>
      {known && <section className="known" data-testid="my-known">
        <h3>{t('list.known')}</h3>
        {known.length ? <ul>{known.map(fact => <li key={fact}>{fact}</li>)}</ul> : <p className="known-none">{t('list.knownNone')}</p>}
      </section>}
      <Mine />
    </div>
  </Sheet>
}

function useOver(expires: string | undefined): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    setOver(false)
    if (!expires) return
    const timer = window.setTimeout(() => setOver(true), Math.max(0, Date.parse(expires) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expires])
  return over
}

function Code({ shown, label, message, over, onCopied }: { shown: FriendCodeDto; label: string; message: StringKey; over: boolean; onCopied?(): void }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS)
    return () => window.clearTimeout(timer)
  }, [copied])
  return <div className="friend-code" data-over={over || undefined}>
    <img src={shown.qr} alt={label} width={148} height={148} />
    <div className="friend-code-side">
      <span className="friend-code-text" data-testid="friend-code" data-code={elided(shown.code)} />
      <button className="list-pill" data-testid="friend-copy" disabled={over} onClick={() => void api.copyText(`${t(message)}\n${shown.code}`).then(() => { setCopied(true); onCopied?.() }, () => undefined)}>{copied && <Check size={14} aria-hidden />}{copied ? t('friendSheet.copied') : t('friendSheet.copy')}</button>
      <p className="friend-until" role="status" data-testid="friend-until">{over ? t('friendSheet.over') : t('friendSheet.until', { time: bubbleTime(shown.expires, uiLanguage()) })}</p>
    </div>
  </div>
}

function Paste({ label, onDone }: { label: string; onDone(result: FriendSheetDto | null): void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const go = () => {
    if (!text.trim() || busy) return
    setBusy(true)
    void api.friendAccept(text).then(onDone, () => onDone({ refused: 'unreachable' })).finally(() => setBusy(false))
  }
  return <div className="friend-paste">
    <label className="friend-field"><span>{label}</span><textarea data-testid="friend-paste" rows={2} value={text} onChange={event => setText(event.target.value)} /></label>
    <button className="list-pill tint" data-testid="friend-open" disabled={!text.trim() || busy} onClick={go}>{busy && <LoaderCircle size={14} className="spin" aria-hidden />}{t('friendSheet.open')}</button>
  </div>
}

function Step({ n, title, state, children }: { n: number; title: string; state: 'done' | 'now' | 'next'; children?: ReactNode }) {
  return <li className="friend-step" data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
    <span className="friend-step-n" aria-hidden>{state === 'done' ? <Check size={13} /> : n}</span>
    <div className="friend-step-body"><h3>{title}</h3>{children}</div>
  </li>
}

export function AddFriendSheet({ onClose }: { onClose(): void }) {
  const [side, setSide] = useState<'give' | 'take'>('give')
  const [invite, setInvite] = useState<FriendSheetDto | null>(null)
  const [exchange, setExchange] = useState<FriendExchange>({})
  const [sent, setSent] = useState(false)
  const hear = (message: FriendSheetDto | null) => setExchange(data => heard(data, message))
  useEffect(() => {
    if (side !== 'give' || invite) return
    void api.friendInvite().then(setInvite, () => setInvite({ refused: 'unreachable' }))
  }, [side, invite])
  useEffect(() => api.onEvent(event => { if (event.type === 'room:changed' && event.added) hear({ added: event.added }) }), [])
  const made = invite && 'code' in invite ? invite : null
  const over = useOver(made?.expires), replyOver = useOver(exchange.reply?.expires)
  const view = exchangeView(exchange, replyOver), added = exchange.added
  const dismiss = useRef(onClose)
  dismiss.current = onClose
  useEffect(() => armAddedClose(added, () => dismiss.current()), [added])
  const pick = (next: typeof side) => { setSide(next); setExchange({}) }
  const again = () => { setExchange({}); setSent(false); setInvite(null) }
  const refused = exchange.refused && <p className="friend-outcome" role="status" data-testid="friend-outcome" data-reason={exchange.refused}>{t(refusalKey(exchange.refused))}</p>
  return <Sheet label={t('friendSheet.title')} testId="add-friend-sheet" onClose={onClose}>
    <h2 className="sheet-title">{t('friendSheet.title')}</h2>
    {added
      ? <div className="friend-done" role="status" data-testid="friend-outcome" data-ok>
        <Avatar name={added} seed={added} size={72} />
        <p>{t('friendSheet.added', { name: added })}</p>
        <button className="list-pill tint" data-testid="friend-done" onClick={onClose}>{t('friendSheet.done')}</button>
      </div>
      : <>
        <div className="segmented" role="tablist">
          {(['give', 'take'] as const).map(one => <button key={one} role="tab" aria-selected={side === one} data-testid={`friend-${one}`} onClick={() => pick(one)}>{t(one === 'give' ? 'friendSheet.give' : 'friendSheet.take')}</button>)}
        </div>
        {side === 'give'
          ? <ol className="friend-steps">
            <Step n={1} title={t('friendSheet.stepSend')} state={sent ? 'done' : 'now'}>
              {invite === null ? <p className="friend-hint" role="status"><LoaderCircle size={14} className="spin" aria-hidden />{t('friendSheet.making')}</p>
                : made ? <><p className="friend-hint">{t('friendSheet.giveHint')}</p><Code shown={made} label={t('friendSheet.qr')} message="friendSheet.message" over={over} onCopied={() => setSent(true)} /></>
                  : <p className="friend-outcome" role="status" data-testid="friend-outcome">{t('friendSheet.failed')}</p>}
            </Step>
            <Step n={2} title={t('friendSheet.stepReply')} state={sent ? 'now' : 'next'}>
              {made && !over && <Paste label={t('friendSheet.paste')} onDone={hear} />}
              {refused}
            </Step>
            <Step n={3} title={t('friendSheet.stepDone')} state="next" />
            {(exchange.refused || over || invite && !made) && <button className="list-pill friend-again" data-testid="friend-again" onClick={again}>{t('friendSheet.remake')}</button>}
          </ol>
          : <ol className="friend-steps">
            <Step n={1} title={t('friendSheet.stepPaste')} state={view === 'reply' ? 'done' : 'now'}>
              {view !== 'reply' && <Paste label={t('friendSheet.pasteInvite')} onDone={hear} />}
              {refused}
            </Step>
            <Step n={2} title={t('friendSheet.stepReturn')} state={view === 'reply' ? 'now' : 'next'}>
              {exchange.reply && <><p className="friend-hint">{t('friendSheet.replyHint')}</p><Code shown={exchange.reply} label={t('friendSheet.replyQr')} message="friendSheet.replyMessage" over={replyOver} /></>}
            </Step>
            <Step n={3} title={t('friendSheet.stepDone')} state="next" />
          </ol>}
        <p className="friend-limits">{t('friendSheet.network')}</p>
      </>}
  </Sheet>
}

export function GroupSheet({ bots, onClose, onMade }: { bots: readonly ListRow[]; onClose(): void; onMade(room: string): void }) {
  const [picked, setPicked] = useState<string[]>([])
  const [full, setFull] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => { list.current?.querySelector<HTMLInputElement>('input')?.focus() }, [])
  const ready = groupPick.ready(picked)
  const toggle = (id: string) => { const next = groupPick.toggle(picked, id); setFull(next === picked); setPicked(next) }
  const make = () => { if (ready) void api.roomCreate(picked).then(room => { if (room) onMade(room) }, () => undefined) }
  const keys = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.nativeEvent.isComposing) return
    const boxes = [...list.current?.querySelectorAll<HTMLInputElement>('input') ?? []], at = boxes.indexOf(document.activeElement as HTMLInputElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); boxes[(at + (event.key === 'ArrowDown' ? 1 : boxes.length - 1)) % boxes.length]?.focus() }
    else if (event.key === 'Enter') { event.preventDefault(); make() }
  }
  return <Sheet label={t('group.sheetTitle')} testId="group-sheet" onClose={onClose}>
    <h2 className="sheet-title">{t('group.sheetTitle')}</h2>
    <ul ref={list} className="group-pick" onKeyDown={keys}>
      {bots.map(bot => <li key={bot.room}>
        <label className="group-pick-row" data-testid={`group-pick-${bot.room}`}>
          <input type="checkbox" checked={picked.includes(bot.room)} onChange={() => toggle(bot.room)} />
          <Avatar name={bot.name} seed={bot.room} {...avatarFace(bot.avatar)} size={28} />
          <span className="group-pick-name">{bot.name}</span>
          {bot.role && <small className="group-pick-role">{bot.role}</small>}
        </label>
      </li>)}
    </ul>
    <p className="group-hint" role="status" data-testid="group-hint">{full ? t('group.max') : ready ? '' : t('group.pickTwo')}</p>
    <div className="group-foot">
      <button className="list-pill tint" data-testid="group-create" aria-disabled={!ready || undefined} onClick={make}>{t('group.create')}</button>
      <button className="list-pill" data-testid="group-close" onClick={onClose}>{t('list.close')}</button>
    </div>
  </Sheet>
}
