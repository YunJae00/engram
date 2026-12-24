import { Square } from 'lucide-react'
import { useEffect, useReducer, useRef, useState } from 'react'
import { api, apiErrorText } from '../api.js'
import type { CardMark } from 'core'
import type { AppSettingsDto, BotDto, EngramEvent, SpeechCause } from '../../../shared/types.js'
import type { SetupItem } from '../../../shared/voice-setup.js'
import { botChannel } from '../../../shared/place.js'
import { DEFAULT_THEME } from '../../../shared/theme.js'
import { Answer } from '../components/Answer.js'
import { ApprovalRow } from '../components/ApprovalRow.js'
import { Avatar, avatarFace } from '../components/Avatar.js'
import { keyIsComposing, useComposingGuard } from '../lib/composing.js'
import { PILL_HOLD_MS, PILL_IDLE, pillLine, pillSeen, pillSettled, type PillLane } from '../lib/voicePill.js'
import { pillCards } from '../../../shared/task-waits.js'
import { threadT } from '../lib/threadLang.js'
import { t, uiLanguage } from '../i18n.js'

interface Shown { room: string | null; setup: SetupItem | null; failed: SpeechCause | null; listening: boolean; heard: string; lane: PillLane }
const CLOSED: Shown = { room: null, setup: null, failed: null, listening: false, heard: '', lane: PILL_IDLE }
type Seen = EngramEvent | { type: 'pill:settled' } | { type: 'pill:working'; room: string }

function seen(shown: Shown, event: Seen): Shown {
  if (event.type === 'pill:open') return event.room === shown.room ? { ...shown, failed: null } : { ...CLOSED, room: event.room }
  if (event.type === 'pill:setup') return { ...shown, setup: event.item }
  if (event.type === 'pill:settled') return { ...shown, lane: pillSettled(shown.lane) }
  if (shown.room === null) return shown
  if (event.type === 'pill:working') return event.room === shown.room && !shown.lane.working ? { ...shown, lane: { working: true, lines: [] } } : shown
  if (event.type === 'speech:listening') return { ...shown, listening: event.pill === true, ...(event.pill ? { failed: null } : { heard: '' }) }
  if (event.type === 'speech:failed') return event.pill && event.room === shown.room ? { ...shown, failed: event.cause } : shown
  if (event.type === 'speech:heard') return event.room === shown.room && shown.listening ? { ...shown, heard: event.text } : shown
  const lane = pillSeen(shown.lane, event, shown.room)
  return lane === shown.lane ? shown : { ...shown, lane }
}

export function VoicePill() {
  const [shown, see] = useReducer(seen, CLOSED)
  const [bot, setBot] = useState<BotDto>()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [cards, setCards] = useState<CardMark[]>([])
  const pillRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listened = useRef(false)
  const ime = useComposingGuard()
  const { room, lane, listening } = shown
  const held = lane.answer !== undefined || lane.stopped !== undefined

  useEffect(() => {
    document.body.classList.add('voice-host')
    const off = api.onEvent(see)
    void api.voiceState().then(open => { see({ type: 'pill:open', room: open.room }); see({ type: 'pill:setup', item: open.setup }); if (open.listening) see({ type: 'speech:listening', room: open.room, pill: true }) }).catch(() => undefined)
    return () => { off(); document.body.classList.remove('voice-host') }
  }, [])
  useEffect(() => {
    listened.current = false
    setError('')
    if (room === null) return
    let live = true
    void api.botsList().then(bots => { if (live) setBot(bots.find(one => one.id === room)) }).catch(() => undefined)
    void api.chatActive().then(active => { if (live && active.includes(botChannel(room))) see({ type: 'pill:working', room }) }).catch(() => undefined)
    const load = () => void api.tasksList().then(tasks => { if (live) setCards(pillCards(tasks, room)) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'tasks:changed') load() })
    return () => { live = false; off(); setCards([]) }
  }, [room])
  useEffect(() => {
    const host = pillRef.current
    if (!host) return
    const observer = new ResizeObserver(() => void api.voiceLayout(Math.ceil(host.scrollHeight) + 20).catch(() => undefined))
    observer.observe(host)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    let theme: NonNullable<AppSettingsDto['theme']> = DEFAULT_THEME, alive = true, updated = false
    const apply = () => { document.documentElement.dataset['theme'] = theme === 'system' ? media.matches ? 'dark' : 'light' : theme }
    const off = api.onEvent(event => { if (event.type === 'settings:changed') { updated = true; theme = event.settings.theme ?? DEFAULT_THEME; apply() } })
    void api.settingsGet().then(settings => { if (alive && !updated) { theme = settings.theme ?? DEFAULT_THEME; apply() } }).catch(() => undefined)
    media.addEventListener('change', apply)
    return () => { alive = false; off(); media.removeEventListener('change', apply) }
  }, [])
  useEffect(() => {
    if (!held) return
    const timer = setTimeout(() => see({ type: 'pill:settled' }), PILL_HOLD_MS)
    return () => clearTimeout(timer)
  }, [held, lane.answer, lane.stopped])
  useEffect(() => {
    if (listening) { listened.current = true; return }
    if (room !== null && listened.current && !lane.working && !held) api.closeVoice()
  }, [room, listening, lane.working, held])

  const submit = async () => {
    if (!text.trim()) return
    setError('')
    try {
      if (await api.voiceSay(text)) setText('')
    } catch (cause) { setError(apiErrorText(cause instanceof Error ? cause.message : String(cause))) }
  }
  const stop = () => {
    if (room !== null) void api.chatAbort(botChannel(room)).catch(() => undefined)
    if (!lane.working) api.closeVoice()
  }

  const name = bot?.name ?? ''
  const words = threadT(uiLanguage())
  const line = pillLine(words, { setup: shown.setup, listening, name }, lane)
  const fix = line.kind !== 'setup' || !shown.setup ? null
    : shown.setup.kind === 'signIn' ? { label: t('banner.login'), run: () => void api.settingsOpen().catch(() => undefined) }
    : shown.setup.kind === 'permission' ? { label: t('setup.openSettings'), run: (name => () => void api.desktopPermissionPane(name).catch(() => undefined))(shown.setup.name) }
    : null
  return <div className="voice-stage" data-testid="voice-pill" data-state={line.kind} data-setup={line.kind === 'setup' ? shown.setup?.kind : undefined} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); api.escapeVoice() } }}>
    <div ref={pillRef} className="voice-pill">
      <div className="voice-row">
        {room !== null && <Avatar name={name} seed={room} {...avatarFace(bot?.avatar)} size={28} state={lane.working ? lane.lines.length ? 'working' : 'thinking' : 'idle'} />}
        <button type="button" className="voice-line" data-testid="voice-line" aria-live="polite" disabled={room === null} title={t('voice.openRoom')} onClick={() => { if (room !== null) void api.roomOpen(room) }}>
          {line.kind === 'answer' ? <Answer text={line.text} compact /> : line.text}
        </button>
        {fix && <button type="button" className="voice-fix" data-testid="voice-fix" onClick={fix.run}>{fix.label}</button>}
        <button type="button" className="voice-stop" data-testid="voice-stop" aria-label={t('bubble.stop')} title={t('bubble.stop')} onClick={stop}><Square size={12} aria-hidden /></button>
      </div>
      <div className="voice-say">
        {shown.heard && !text && <span className="voice-heard" data-testid="voice-heard">{shown.heard}</span>}
        <input ref={inputRef} data-testid="voice-input" aria-label={t('voice.placeholder')} placeholder={shown.heard ? '' : t('voice.placeholder')} maxLength={2000} value={text} 
          onChange={event => { setText(event.target.value); setError('') }}
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onKeyDown={event => {
            if (ime.blocks(event)) {
              if (event.key === 'Enter' && !keyIsComposing(event.nativeEvent)) event.preventDefault()
              return
            }
            if (event.key !== 'Enter') return
            event.preventDefault()
            if (!event.repeat) void submit()
          }} />
      </div>
      {cards.map(card => <ApprovalRow key={card.id} mark={card} t={words} arrived />)}
      {(error || shown.failed) && <span className="voice-error" role="alert" data-testid="voice-error">{error || t(`speech.failed.${shown.failed!}`)}</span>}
    </div>
  </div>
}
