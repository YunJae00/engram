import { X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ListRow } from 'core'
import type { FriendSheetDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { useEscape } from '../lib/useEscape.js'
import { Avatar, avatarImage } from '../components/Avatar.js'
import { exchangeView, heard, type FriendExchange } from './friendExchange.js'
import { RowLine } from './RowLine.js'

function Sheet({ label, testId, onClose, children }: { label: string; testId: string; onClose(): void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useEscape(onClose)
  useEffect(() => { box.current?.focus() }, [])
  return <div className="sheet-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div ref={box} className="sheet" role="dialog" aria-modal="true" aria-label={label} data-testid={testId} tabIndex={-1}>
      <button className="list-icon sheet-close" aria-label={t('list.close')} onClick={onClose}><X size={15} aria-hidden /></button>
      {children}
    </div>
  </div>
}

export function ProfileSheet({ row, onClose, onChat }: { row: ListRow; onClose(): void; onChat(): void }) {
  return <Sheet label={t('list.profile')} testId="profile-sheet" onClose={onClose}>
    <div className="profile">
      <Avatar name={row.name} seed={row.room} image={avatarImage(row.avatar)} size={72} />
      <h2>{row.name}</h2>
      {row.kind === 'bot' && row.role && <p className="profile-note" data-testid="profile-role">{row.role}</p>}
      {row.kind === 'friend'
        ? <>
          <p className="profile-line">{t('list.friendBots', { owner: row.owner ?? '' })} · {t(row.connected ? 'list.online' : 'list.offline')}</p>
          <p className="profile-note" data-testid="profile-tells">{t(row.tells === false ? 'list.tellsNothing' : 'list.mayTell')}</p>
        </>
        : <p className="profile-line">{row.working || row.line ? <RowLine row={row} /> : t(row.primary ? 'list.lead' : 'list.teammate')}</p>}
      <button className="list-pill" data-testid="profile-chat" onClick={onChat}>{t('list.chat')}</button>
    </div>
  </Sheet>
}

function Code({ shown, label }: { shown: { link: string; qr: string }; label: string }) {
  const [copied, setCopied] = useState(false)
  return <div className="friend-code">
    <img src={shown.qr} alt={label} width={168} height={168} />
    <button className="list-pill" data-testid="friend-copy" onClick={() => void api.copyText(shown.link).then(() => setCopied(true), () => undefined)}>{copied ? t('friendSheet.copied') : t('friendSheet.copy')}</button>
  </div>
}

function Paste({ label, onDone }: { label: string; onDone(result: FriendSheetDto | null): void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const go = () => {
    if (!text.trim() || busy) return
    setBusy(true)
    void api.friendAccept(text).then(onDone, () => onDone({ refused: true })).finally(() => setBusy(false))
  }
  return <div className="friend-paste">
    <label className="friend-field"><span>{label}</span><textarea data-testid="friend-paste" rows={3} value={text} onChange={event => setText(event.target.value)} /></label>
    <button className="list-pill tint" data-testid="friend-open" disabled={!text.trim() || busy} onClick={go}>{t('friendSheet.open')}</button>
  </div>
}

function Outcome({ refused }: { refused: boolean | undefined }) {
  if (!refused) return null
  return <p className="friend-outcome" role="status" data-testid="friend-outcome">{t('friendSheet.refused')}</p>
}

export function AddFriendSheet({ onClose }: { onClose(): void }) {
  const [side, setSide] = useState<'give' | 'take'>('give')
  const [invite, setInvite] = useState<FriendSheetDto | null>(null)
  const [exchange, setExchange] = useState<FriendExchange>({})
  const hear = (message: FriendSheetDto | null) => setExchange(data => heard(data, message))
  useEffect(() => {
    if (side !== 'give' || invite) return
    void api.friendInvite().then(setInvite, () => setInvite({ refused: true }))
  }, [side, invite])
  useEffect(() => api.onEvent(event => { if (event.type === 'room:changed' && event.added) hear({ added: event.added }) }), [])
  const pick = (next: typeof side) => { setSide(next); setExchange({}) }
  const view = exchangeView(exchange)
  if (view === 'added') return <Sheet label={t('friendSheet.title')} testId="add-friend-sheet" onClose={onClose}>
    <div className="friend-done" role="status" data-testid="friend-outcome" data-ok>
      <Avatar name={exchange.added ?? ''} seed={exchange.added ?? ''} size={72} />
      <p>{t('friendSheet.added', { name: exchange.added ?? '' })}</p>
      <button className="list-pill tint" data-testid="friend-done" onClick={onClose}>{t('friendSheet.done')}</button>
    </div>
  </Sheet>
  return <Sheet label={t('friendSheet.title')} testId="add-friend-sheet" onClose={onClose}>
    <h2 className="sheet-title">{t('friendSheet.title')}</h2>
    <div className="segmented" role="tablist">
      {(['give', 'take'] as const).map(one => <button key={one} role="tab" aria-selected={side === one} data-testid={`friend-${one}`} onClick={() => pick(one)}>{t(one === 'give' ? 'friendSheet.give' : 'friendSheet.take')}</button>)}
    </div>
    {side === 'give'
      ? <div className="friend-side">
        {invite === null ? <p className="friend-hint" role="status">{t('friendSheet.making')}</p>
          : 'link' in invite ? <><p className="friend-hint">{t('friendSheet.giveHint')}</p><Code shown={invite} label={t('friendSheet.qr')} /><Paste label={t('friendSheet.paste')} onDone={hear} /></>
            : <Outcome refused={'refused' in invite} />}
      </div>
      : <div className="friend-side">
        {view === 'reply' && exchange.reply ? <><p className="friend-hint">{t('friendSheet.replyHint')}</p><Code shown={exchange.reply} label={t('friendSheet.replyQr')} /></>
          : <Paste label={t('friendSheet.pasteInvite')} onDone={hear} />}
      </div>}
    <Outcome refused={exchange.refused} />
    <p className="friend-limits">{t('friendSheet.expiry')}<br />{t('friendSheet.network')}</p>
  </Sheet>
}
