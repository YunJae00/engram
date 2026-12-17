import { botChannel } from '../../shared/place.js'
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { api } from './api.js'
import { AppNotices, Toast, useToastDismiss } from './components/AppNotices.js'
import { ComputerStatus } from './components/ComputerStatus.js'
import { ArtifactSheet } from './components/ArtifactSheet.js'
import { FirstSetup } from './components/FirstSetup.js'
import { AppProvider } from './state.js'
import { useShellState } from './state-slices.js'
import { t } from './i18n.js'
import { threadLang, threadWords } from './lib/threadLang.js'
import { botThreads } from './lib/botThreadsLive.js'
import { ListBody, useListRows } from './list/ListWindow.js'
import { shownAfter } from './lib/shownRoom.js'
import type { ListRows } from 'core'
import type { FirstSetupDto, UpdateCheckDto } from '../../shared/types.js'

const ControlOverlay = lazy(() => import('./views/ControlOverlay.js').then((m) => ({ default: m.ControlOverlay })))
const ControlPill = lazy(() => import('./views/ControlPill.js').then((m) => ({ default: m.ControlPill })))
const Onboarding = lazy(() => import('./views/Onboarding.js').then((m) => ({ default: m.Onboarding })))
const RoomView = lazy(() => import('./views/RoomView.js').then((m) => ({ default: m.RoomView })))
const QuickCapture = lazy(() => import('./views/QuickCapture.js').then((m) => ({ default: m.QuickCapture })))
const SettingsView = lazy(() => import('./views/SettingsView.js').then((m) => ({ default: m.SettingsView })))

function Windowed({ testId, children }: { testId: string; children: ReactNode }) {
  const { toast } = useShellState()
  const hideToast = useToastDismiss()
  const [artifactId, setArtifactId] = useState<string | null>(null)
  useEffect(() => {
    const openArtifact = (event: Event) => {
      const id = String((event as CustomEvent<string>).detail)
      if (/\.(md|txt|csv|tsv|json)$/i.test(id)) setArtifactId(id)
      else void api.artifactOpen(id).catch(() => setArtifactId(id))
    }
    window.addEventListener('engram:open-artifact', openArtifact)
    return () => window.removeEventListener('engram:open-artifact', openArtifact)
  }, [])
  return <div className="shell" data-testid={testId} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'none' }} onDrop={(event) => event.preventDefault()}>
    {children}
    {artifactId && <ArtifactSheet id={artifactId} onClose={() => setArtifactId(null)} />}
    {toast && <Toast key={toast.id} message={toast.message} onDone={hideToast} />}
    <ComputerStatus />
  </div>
}

const takenNotice = (room: string, app: string): string => threadWords(threadLang(botThreads.thread(room).messages)).foregroundTaken(app)

function RoomShell({ room }: { room: string }) {
  const { showToast } = useShellState()
  const rows = useListRows()
  const name = rows?.people.flatMap(section => section.rows).find(row => row.room === room)?.name
  useEffect(() => { if (name) document.title = name }, [name])
  useEffect(() => api.onEvent((e) => {
    if (e.type === 'task:notice' && e.foreground?.lane === botChannel(room)) showToast(takenNotice(room, e.foreground.app))
  }), [room, showToast])
  return <Windowed testId="room-shell"><Suspense fallback={null}><RoomView room={room} rows={rows} onOpen={next => { if (next !== room) void api.roomOpen(next) }} /></Suspense></Windowed>
}

const NARROW = '(max-width: 559px)', SIDEBAR_KEY = 'engram:sidebar-width', SIDEBAR = { least: 260, start: 300, most: 360 }

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches)
  useEffect(() => {
    const media = matchMedia(NARROW), change = () => setNarrow(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  return narrow
}

function useShownRoom(rows: ListRows | null, narrow: boolean) {
  const [selected, setSelected] = useState<string | null>(null)
  const away = useRef<ReadonlySet<string>>(new Set())
  const back = useRef<string | null>(null), began = useRef(false), known = useRef<ReadonlySet<string>>(new Set())
  const lead = rows?.people[0]?.rows[0]?.room
  const select = (room: string | null) => setSelected(current => { if (current !== room) back.current = current; return room })
  useEffect(() => {
    if (!rows) return
    const now = new Set(rows.people.flatMap(section => section.rows).map(row => row.room))
    if (!began.current && lead) { began.current = true; select(lead) }
    else setSelected(current => current && known.current.has(current) && !now.has(current) ? lead ?? null : current)
    known.current = now
  }, [rows, lead])
  useEffect(() => {
    let live = true
    void api.roomShow(narrow ? null : selected).then(here => { if (live && !here) setSelected(null) }).catch(() => undefined)
    return () => { live = false }
  }, [narrow, selected])
  useEffect(() => {
    let heard = false
    const take = (rooms: string[]) => { const was = away.current, now = new Set(rooms); away.current = now; setSelected(current => shownAfter(current, back.current, was, now)) }
    void api.roomWindows().then(rooms => { if (!heard) take(rooms) }).catch(() => undefined)
    return api.onEvent(e => { if (e.type === 'room:window') { heard = true; take(e.rooms) } })
  }, [])
  const detach = (room: string) => void api.roomOpen(room)
  const pick = (room: string) => { if (narrow || away.current.has(room)) detach(room); else select(room) }
  const picking = useRef(pick)
  picking.current = pick
  useEffect(() => api.onEvent(e => { if (e.type === 'room:pick') picking.current(e.room) }), [])
  return { selected, detach, pick }
}

function MainPanes({ personName, notices, onSettings }: { personName: string; notices: ReactNode; onSettings(): void }) {
  const { showToast } = useShellState()
  const rows = useListRows()
  const narrow = useNarrow()
  const { selected, pick, detach } = useShownRoom(rows, narrow)
  const shown = useRef(selected)
  shown.current = selected
  const [width, setWidth] = useState(() => Math.min(SIDEBAR.most, Math.max(SIDEBAR.least, Number(localStorage.getItem(SIDEBAR_KEY)) || SIDEBAR.start)))
  const drag = (down: ReactMouseEvent) => {
    down.preventDefault()
    const move = (e: MouseEvent) => setWidth(Math.min(SIDEBAR.most, Math.max(SIDEBAR.least, e.clientX)))
    const up = (e: MouseEvent) => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      localStorage.setItem(SIDEBAR_KEY, String(Math.min(SIDEBAR.most, Math.max(SIDEBAR.least, e.clientX))))
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  useEffect(() => api.onEvent((e) => {
    if (e.type === 'task:notice' && shown.current && e.foreground?.lane === botChannel(shown.current)) showToast(takenNotice(shown.current, e.foreground.app))
  }), [showToast])
  return <div className="main-shell" data-testid="main-shell" data-narrow={narrow || undefined} style={{ '--sidebar-width': `${width}px` } as CSSProperties}>
    <ListBody rows={rows} personName={personName} selected={narrow ? null : selected} notices={notices} onPick={pick} onDetach={detach} onSettings={onSettings} />
    {!narrow && <>
      <div className="main-divider" role="separator" aria-orientation="vertical" onMouseDown={drag} />
      <main className="main-room" data-testid="main-room">
        {selected
          ? <Suspense fallback={null}><RoomView key={selected} room={selected} rows={rows} onOpen={pick} /></Suspense>
          : rows && <p className="main-empty" data-testid="main-empty">{t('main.pick')}</p>}
      </main>
    </>}
  </div>
}

let settingsHeld = false

function MainShell() {
  const { engines, pendingWork, vaultReady, vaultError, enginesDetected, showToast } = useShellState()
  const [settingsOpen, setSettingsOpen] = useState(settingsHeld)
  useEffect(() => { settingsHeld = settingsOpen }, [settingsOpen])
  const [update, setUpdate] = useState<UpdateCheckDto | null>(null)
  const [personName, setPersonName] = useState('')
  const [setup, setSetup] = useState<FirstSetupDto | null>()
  useEffect(() => {
    void api.settingsGet().then(value => setPersonName(value.personName ?? '')).catch(() => undefined)
    return api.onEvent((e) => {
      if (e.type === 'update:changed') setUpdate(e.update)
      else if (e.type === 'settings:changed' && e.settings.personName !== undefined) setPersonName(e.settings.personName)
      else if (e.type === 'task:notice' && !e.foreground) showToast(e.message)
      else if (e.type === 'brain:setup') setSettingsOpen(true)
    })
  }, [showToast])
  useEffect(() => {
    if (!vaultReady) return
    let alive = true
    void api.firstSetupStatus().then(status => { if (alive) setSetup(status) }).catch(() => { if (alive) setSetup(null) })
    const off = api.onEvent(event => { if (event.type === 'firstSetup:changed') setSetup(event.status) })
    return () => { alive = false; off() }
  }, [vaultReady])

  if (vaultReady && setup === undefined) return null
  return <Windowed testId="list-shell">
    {vaultError ? (
      <div className="empty-view vault-failed" data-testid="vault-failed">
        <strong>{t('shell.failedTitle')}</strong>
        <p>{t('shell.failedBody')}</p>
        <code className="vault-failed-path">{vaultError.root}</code>
        <code className="vault-failed-why">{vaultError.message}</code>
        <div className="vault-failed-actions">
          <button onClick={() => void api.revealVaultRoot(vaultError.root)}>{t('shell.failedReveal')}</button>
          <button onClick={() => void api.relaunch()}>{t('shell.failedRetry')}</button>
        </div>
      </div>
    ) : !vaultReady ? (
      <div className="empty-view vault-opening" data-testid="vault-opening">{t('shell.opening')}</div>
    ) : <MainPanes personName={personName} onSettings={() => setSettingsOpen(true)}
      notices={<>{setup?.waiting && <FirstSetup status={setup} />}<AppNotices engines={engines} enginesDetected={enginesDetected} pendingWork={pendingWork} update={update} vaultReady={vaultReady} onOpenSettings={() => setSettingsOpen(true)} /></>} />}
    {settingsOpen && <Suspense fallback={null}><SettingsView onClose={() => setSettingsOpen(false)} /></Suspense>}
  </Windowed>
}

export function App() {
  const hash = window.location.hash
  if (hash.startsWith('#room/'))
    return (
      <AppProvider>
        <RoomShell room={decodeURIComponent(hash.slice('#room/'.length))} />
      </AppProvider>
    )
  const lone = hash === '#quick' ? <QuickCapture /> : hash === '#onboarding' ? <Onboarding /> : hash === '#overlay' ? <ControlOverlay /> : hash === '#overlay-pill' ? <ControlPill /> : null
  if (lone) return <Suspense fallback={null}>{lone}</Suspense>
  return (
    <AppProvider>
      <MainShell />
    </AppProvider>
  )
}
