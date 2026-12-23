import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DeskHudDto, DesktopControlStatusDto } from '../../../shared/desktop.js'
import { api } from '../api.js'
import { BotMark } from '../components/Avatar.js'
import { uiLanguage } from '../i18n.js'
import { appGateTitle, threadT } from '../lib/threadLang.js'

const COMPANION_DX = 14
const COMPANION_DY = 12
const COMPANION_REST_MS = 1800

interface Point { x: number; y: number }
interface Size { width: number; height: number }
type Mode = 'running' | 'paused' | 'off'

if (typeof document !== 'undefined') {
  document.getElementById('boot')?.remove()
  document.body.classList.add('control-host')
}

function modeOf(status: DesktopControlStatusDto): Mode {
  if (status.state === 'running') return 'running'
  if (status.state === 'paused' && status.resumable) return 'paused'
  return 'off'
}

function place(point: Point): { transform: string } {
  return { transform: `translate(${point.x + COMPANION_DX}px, ${point.y + COMPANION_DY}px)` }
}

export function ControlOverlay() {
  const [status, setStatus] = useState<DesktopControlStatusDto>({ state: 'idle' })
  const [pointer, setPointer] = useState<Point | null>(null)
  const [awake, setAwake] = useState(false)
  const [presses, setPresses] = useState(0)
  const restTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    let stale = false
    void api.desktopOverlayStatus().then((current) => { if (!stale) setStatus(current) }).catch((error: unknown) => console.error('control overlay status', error))
    const off = api.onEvent((event) => {
      if (event.type === 'desktop:control') {
        stale = true
        setStatus(event.control)
        if (event.control.state !== 'running') setPointer(null)
        return
      }
      if (event.type !== 'desktop:pointer') return
      const point = { x: event.x, y: event.y }
      setPointer(point)
      setAwake(true)
      if (event.press) setPresses((count) => count + 1)
      window.clearTimeout(restTimer.current)
      restTimer.current = window.setTimeout(() => setAwake(false), COMPANION_REST_MS)
    })
    return () => {
      stale = true
      off()
      window.clearTimeout(restTimer.current)
    }
  }, [])

  const mode = modeOf(status)
  const lastApplication = useRef(status.application)
  if (mode !== 'off') lastApplication.current = status.application
  const application = mode === 'off' ? lastApplication.current : status.application
  const companion = mode === 'running' && pointer !== null && !status.application
  const appBounds = application?.bounds
  return (
    <div className="control-overlay" data-testid="control-overlay" data-state={mode} data-scope={application ? 'application' : 'desktop'} data-engine={status.engine ?? 'default'}>
      <div className="control-overlay-glow" data-visible={mode !== 'off' && !application?.nativeFrame && (!application || application.visible)} style={appBounds ? { inset: 'auto', left: 0, top: 0, transform: `translate(${appBounds.x}px, ${appBounds.y}px)`, width: appBounds.width, height: appBounds.height, borderRadius: 8 } : undefined} />
      {companion && (
        <div className="control-overlay-cursor" data-awake={awake ? 'true' : 'false'}>
          <span className="control-overlay-mark" style={place(pointer)}>
            <span key={presses} data-pressed={presses > 0 ? 'true' : undefined}><BotMark size={22} /></span>
          </span>
        </div>
      )}
    </div>
  )
}

export function hudSpot(point: Point, box: Size, view: Size): Point {
  const x = point.x + COMPANION_DX + box.width > view.width ? point.x - COMPANION_DX - box.width : point.x + COMPANION_DX
  const y = point.y + COMPANION_DY + box.height > view.height ? point.y - COMPANION_DY - box.height : point.y + COMPANION_DY
  return { x: Math.max(0, x), y: Math.max(0, y) }
}

export function HudBubble({ hud, point, box, view, busy = false, decide, hover }: { hud: DeskHudDto | null; point: Point | null | undefined; box: Size; view: Size; busy?: boolean; decide?(answer: 'approve' | 'decline'): void; hover?(over: boolean): void }) {
  if (!hud || !point) return null
  const t = threadT(hud.card?.lang ?? uiLanguage())
  const text = hud.card ? appGateTitle(hud.text, t.lang) ?? t('card.press', { words: hud.text }) : hud.text
  const spot = hudSpot(point, box, view)
  return (
    <div className="desk-hud" data-testid="desk-hud" data-kind={hud.kind} style={{ transform: `translate(${spot.x}px, ${spot.y}px)` }} onMouseEnter={() => hover?.(true)} onMouseLeave={() => hover?.(false)}>
      <span className="desk-hud-mark"><BotMark size={16} /></span>
      <span className="desk-hud-text">{text}</span>
      {hud.card && (
        <span className="desk-hud-actions">
          <button type="button" className="secondary" data-testid="hud-cancel" disabled={busy} onClick={() => decide?.('decline')}>{t('hud.cancel')}</button>
          <button type="button" className="primary" data-testid="hud-allow" disabled={busy} onClick={() => decide?.('approve')}>{t('hud.allow')}</button>
        </span>
      )}
    </div>
  )
}

export function DeskHud() {
  const [hud, setHud] = useState<DeskHudDto | null>(null)
  const [pointer, setPointer] = useState<Point | null>(null)
  const [box, setBox] = useState<Size>({ width: 280, height: 48 })
  const [busy, setBusy] = useState(false)
  const pin = useRef<{ id: string; point: Point } | undefined>(undefined)
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let stale = false
    void api.desktopHud().then((current) => { if (!stale) setHud(current) }).catch((error: unknown) => console.error('desk hud', error))
    const off = api.onEvent((event) => {
      if (event.type === 'desktop:hud') { stale = true; setHud(event.hud); setBusy(false) }
      else if (event.type === 'desktop:pointer') setPointer({ x: event.x, y: event.y })
    })
    return () => { stale = true; off() }
  }, [])

  useLayoutEffect(() => {
    const shown = host.current?.firstElementChild as HTMLElement | null | undefined
    if (shown && (shown.offsetWidth !== box.width || shown.offsetHeight !== box.height)) setBox({ width: shown.offsetWidth, height: shown.offsetHeight })
  })

  if (hud?.card && pointer && pin.current?.id !== hud.card.id) pin.current = { id: hud.card.id, point: pointer }
  const card = hud?.card
  const decide = (answer: 'approve' | 'decline'): void => {
    if (!card) return
    setBusy(true)
    void api.taskDecide(card.task, card.id, answer).catch((error: unknown) => { console.error('desk hud answer', error); setBusy(false) })
  }
  const hover = (over: boolean): void => { if (card) void api.desktopHudHover(over).catch((error: unknown) => console.error('desk hud hover', error)) }
  return (
    <div className="control-overlay" ref={host}>
      <HudBubble hud={hud} point={card ? pin.current?.point : pointer} box={box} view={{ width: window.innerWidth, height: window.innerHeight }} busy={busy} decide={decide} hover={hover} />
    </div>
  )
}
