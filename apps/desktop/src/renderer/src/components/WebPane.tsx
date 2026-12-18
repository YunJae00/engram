import { ChevronsRight, Globe, LoaderCircle, Maximize2, MessageCircle, PanelLeft, PictureInPicture2, Square } from 'lucide-react'
import type { BrowserTabDto } from '../../../shared/types.js'
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { api } from '../api.js'
import { agentMirror } from '../lib/agentMirrorLive.js'
import { useWebPane, webPane } from '../lib/webPane.js'
import { useTakenLanes } from '../lib/screenLanes.js'
import { usePageShown } from './usePreviewFrames.js'
import { BotMark } from './Avatar.js'
import { MirrorSurface } from './MirrorSurface.js'
import { NativeSurface } from './NativeSurface.js'
import { useNativeBrowser } from '../lib/nativeSurfaces.js'
import { t } from '../i18n.js'
import { useShellState } from '../state-slices.js'
import { BrowserActions } from './BrowserActions.js'
import { useBrowserViewport } from '../lib/useBrowserViewport.js'
import { browserAddress } from '../lib/browser-start.js'
import { useComposingGuard } from '../lib/composing.js'
import { keepTabInView } from '../lib/tabRow.js'
import { motionMs } from '../lib/motion.js'

const WIDTH_KEY = 'engram.webpane.width'
const MIN_W = 380
const MAX_SHARE = 0.72
const DEFAULT_SHARE = 0.52
const addressDrafts = new Map<string, string>()

function BrowserAddress({ page, url, channel, loading }: { page: string; url?: string; channel: string; loading: boolean }) {
  const { showToast } = useShellState()
  const [draft, keepDraft] = useState<string | null>(() => addressDrafts.get(page) ?? null)
  const setDraft = (held: string | null) => {
    if (held === null) addressDrafts.delete(page)
    else addressDrafts.set(page, held)
    keepDraft(held)
  }
  const [pending, setPending] = useState(false)
  const navigating = useRef(false)
  const ime = useComposingGuard()
  const field = useRef<HTMLInputElement>(null)
  const shown = draft ?? (url === 'about:blank' ? '' : (url ?? ''))
  useEffect(() => {
    if (document.activeElement !== field.current && field.current) field.current.scrollLeft = 0
  }, [url])
  const go = () => {
    if (navigating.current || !shown.trim()) return
    let address: string
    try { address = browserAddress(shown) }
    catch (error) { showToast(error instanceof Error ? error.message : String(error)); return }
    setDraft(address)
    navigating.current = true; setPending(true)
    void api.agentGo(address, channel).then(() => { if (addressDrafts.get(page) === address) setDraft(null) }).catch((error: unknown) => showToast(error instanceof Error ? error.message : 'Could not open the website')).finally(() => { navigating.current = false; setPending(false) })
  }
  return (
    <div className="browser-address-field" aria-busy={pending || loading}><Globe size={14} className="browser-address-icon" aria-hidden /><input
      ref={field}
      className="live-address"
      data-testid="live-address"
      aria-label={t('web.address')}
      placeholder={t('web.addressHint')}
      value={shown}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={(event) => {
        const input = event.currentTarget
        requestAnimationFrame(() => {
          input.scrollLeft = 0
        })
      }}
      onCompositionStart={ime.onCompositionStart}
      onCompositionEnd={ime.onCompositionEnd}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { setDraft(null); return }
        if (e.key !== 'Enter' || ime.blocks(e)) return
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) go()
      }}
    />{(pending || loading) && <LoaderCircle size={14} className="computer-spinner" aria-label={t('web.opening')} />}</div>
  )
}

function BrowserTabs({ tabs, channel }: { tabs: BrowserTabDto[]; channel: string }) {
  const { showToast } = useShellState()
  if (!tabs.length) return null
  return (
    <div className="browser-tabs" data-testid="browser-tabs" role="tablist" aria-label={t('web.tabs')}>
      {tabs.map(tab => {
        const blank = !tab.url || tab.url === 'about:blank'
        const name = tab.title || (blank ? t('web.newTab') : tab.url.replace(/^https?:\/\//, ''))
        return <button key={tab.id} ref={tab.active ? keepTabInView : undefined} type="button" role="tab" className="browser-tab" aria-selected={tab.active} aria-busy={tab.loading} title={name} onClick={() => { if (!tab.active) void api.agentTab(channel, tab.id).catch((error: unknown) => showToast(error instanceof Error ? error.message : String(error))) }}>{tab.loading ? <LoaderCircle size={13} className="computer-spinner" aria-label={t('web.opening')} /> : <Globe size={13} aria-hidden />}<span>{name}</span></button>
      })}
    </div>
  )
}

function BrowserStart() {
  return <div className="web-pane-empty browser-start" data-testid="browser-start"><span className="browser-start-mark"><Globe size={22} aria-hidden /></span><p>{t('web.startHint')}</p></div>
}

type Held = { mode: 'side' | 'full' | null; motion?: 'enter' | 'exit'; swap?: boolean }

export function WebPane({ channel, busy, docked, onStop, children, toolbar }: { channel: string; busy: boolean; docked: boolean; onStop(): void; children?: ReactNode; toolbar?: ReactNode }) {
  const native = useNativeBrowser()
  const { activity } = useShellState()
  const active = activity === 'bots'
  const [visible, setVisible] = useState(document.visibilityState === 'visible')
  useEffect(() => { setVisible(document.visibilityState === 'visible') }, [active])
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  const { folded, phase, compact } = useWebPane(channel)
  const yours = useTakenLanes().includes(channel)
  const strip = yours || (busy && phase !== 'idle')
  const paged = usePageShown(channel)
  useEffect(() => {
    if (!active) return
    agentMirror.select(channel)
    void api.agentLane(channel).catch(() => {})
    void agentMirror.ask()
  }, [channel, active])
  const { on, url, frame, lane, tabs } = useSyncExternalStore(agentMirror.subscribe, agentMirror.getSnapshot)
  const mine = lane === channel
  const shownTab = mine ? (tabs.find(tab => tab.active)?.id ?? '') : ''
  const shownPage = `${channel}:${shownTab}`
  const loading = mine && tabs.some(tab => tab.active && tab.loading)
  const liveHere = on && mine
  const frameHere = frame && mine
  const frozen = !on && frameHere
  const target = paged === 'card' ? null : paged
  const wasDocked = useRef(docked)
  const [held, setHeld] = useState<Held>({ mode: target })
  const closing = held.motion === 'exit'
  if (target ? held.mode !== target || closing : held.mode && !closing) {
    setHeld(target
      ? { mode: target, ...(held.mode && !closing ? {} : { motion: 'enter', swap: wasDocked.current && !docked }) }
      : { mode: held.mode, motion: 'exit', swap: docked && !wasDocked.current })
  }
  useEffect(() => { wasDocked.current = docked })
  const box = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!held.motion) return
    const leaving = held.motion === 'exit'
    if (leaving && (document.activeElement === document.body || box.current?.contains(document.activeElement))) box.current?.closest('.bots-main')?.querySelector<HTMLElement>('.bots-write textarea')?.focus()
    const timer = setTimeout(() => setHeld(now => now === held ? { mode: leaving ? null : held.mode } : now), motionMs('--motion-slow'))
    return () => clearTimeout(timer)
  }, [held])
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || 0)
  const showing = liveHere && visible && active && !folded
  useEffect(() => {
    if (!showing) return
    agentMirror.showPixels(true)
    return () => agentMirror.showPixels(false)
  }, [showing])
  useEffect(() => {
    if (!showing || native) return
    void api.agentRefresh().catch(() => {})
  }, [showing, url, native])
  const drag = (down: React.MouseEvent) => {
    down.preventDefault()
    const fromX = down.clientX
    const started = width || Math.round(window.innerWidth * DEFAULT_SHARE)
    const move = (e: MouseEvent) => {
      const next = Math.max(MIN_W, Math.min(window.innerWidth * MAX_SHARE, started + (fromX - e.clientX)))
      setWidth(next)
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      setWidth((held) => {
        localStorage.setItem(WIDTH_KEY, String(held))
        return held
      })
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  const stage = useRef<HTMLDivElement>(null)
  useBrowserViewport(stage, channel, Boolean(liveHere || frozen) && target !== null && !native && active)
  if (!held.mode) return null
  return (
    <aside
      className={`web-pane${frozen ? ' frozen' : ''}`}
      data-testid="web-pane"
      data-mode={held.mode}
      data-motion={held.motion}
      data-swap={held.swap || undefined}
      data-work={busy ? phase : 'idle'}
      ref={(element) => { box.current = element; if (element) element.inert = closing }}
      style={width ? ({ '--web-pane-width': `${width}px` } as CSSProperties) : undefined}
    >
      <div className="web-pane-grip" onMouseDown={drag} aria-hidden />
      <div className="web-pane-inner">
        {toolbar}
        <BrowserTabs channel={channel} tabs={mine ? tabs : []} />
        <div className="web-pane-bar">
          <BrowserActions key={`actions-${shownPage}`} lane={channel} url={mine ? url : undefined} live={liveHere} />
          <BrowserAddress key={`address-${shownPage}`} page={shownPage} channel={channel} url={mine ? url : ''} loading={loading} />
          {busy && (
            <button className="web-pane-stop" data-testid="web-pane-stop" onClick={onStop}>
              <Square size={10} strokeWidth={2.5} aria-hidden /> {t('bubble.stop')}
            </button>
          )}
          <span className="web-pane-tools">
            {held.mode === 'full'
              ? <button className="web-pane-back" data-testid="web-pane-back" onClick={() => { if (compact) webPane.preview(channel); else webPane.expand(channel, false) }}>{compact ? <MessageCircle size={14} aria-hidden /> : <PanelLeft size={14} aria-hidden />}{t(compact ? 'live.toChat' : 'live.beside')}</button>
              : <>
                <button className="live-dock-act" aria-label={t('live.small')} title={t('live.small')} onClick={() => webPane.preview(channel)}><PictureInPicture2 size={15} aria-hidden /></button>
                <button className="live-dock-act" data-testid="web-pane-expand" aria-label={t('live.bigger')} title={t('live.bigger')} onClick={() => webPane.expand(channel, true)}><Maximize2 size={15} aria-hidden /></button>
                <button className="live-dock-act" data-testid="web-pane-fold" aria-label={t('live.fold')} title={t('live.fold')} onClick={() => webPane.fold(channel)}><ChevronsRight size={15} aria-hidden /></button>
              </>}
          </span>
          {loading && <div className="web-pane-loading" data-testid="web-pane-loading" role="progressbar" aria-label={t('web.opening')} />}
        </div>
        <div className="web-work-status" data-testid="web-work-status" data-held={yours || undefined} role="status" aria-live="polite" aria-hidden={!strip}>
          <div><BotMark size={15} /><strong>{t(yours ? 'live.yours' : 'live.working')}</strong><span>{t(yours ? 'live.yoursHint' : 'live.takeOverHint')}</span>
            {strip && <button className="web-hold" data-testid={yours ? 'web-hand-back' : 'web-take-over'} onClick={() => void api.agentHold(channel, !yours).catch(() => {})}>{t(yours ? 'live.handBack' : 'live.takeOver')}</button>}</div>
        </div>
        <div className="web-pane-stage" ref={stage} data-loading={loading || undefined}>
          {(!liveHere && !frameHere) || (mine && url === 'about:blank') ? <BrowserStart /> : <>
            {liveHere && <p className="web-pane-waiting" data-testid="web-pane-waiting"><LoaderCircle size={15} className="spin" aria-hidden />{t('live.waiting')}</p>}
            {native ? <NativeSurface key={channel} lane={channel} tab={shownTab} tabs={mine ? tabs.map(tab => tab.id) : []} loading={loading} active={liveHere && active} /> : <MirrorSurface key={channel} lane={channel} tab={shownTab} live={liveHere && !closing && active} hasFrame={frameHere} />}
          </>}
        </div>
        {frozen && <div className="web-pane-note">{t('live.closed')}</div>}
        {children}
      </div>
    </aside>
  )
}
