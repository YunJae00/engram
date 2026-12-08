import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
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
import { ListWindow } from './list/ListWindow.js'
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

function RoomShell({ room }: { room: string }) {
  const { showToast } = useShellState()
  useEffect(() => api.onEvent((e) => {
    if (e.type === 'task:notice' && e.foreground?.lane === `bot-${room}`) showToast(threadWords(threadLang(botThreads.thread(room).messages)).foregroundTaken(e.foreground.app))
  }), [room, showToast])
  return <Windowed testId="room-shell"><Suspense fallback={null}><RoomView room={room} /></Suspense></Windowed>
}

function ListShell() {
  const { engines, pendingWork, vaultReady, vaultError, enginesDetected, showToast } = useShellState()
  const [settingsOpen, setSettingsOpen] = useState(false)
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
  if (setup?.waiting) return <FirstSetup status={setup} />
  return <Windowed testId="list-shell">
    <AppNotices engines={engines} enginesDetected={enginesDetected} pendingWork={pendingWork} update={update} vaultReady={vaultReady} onOpenSettings={() => setSettingsOpen(true)} />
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
    ) : <ListWindow personName={personName} onSettings={() => setSettingsOpen(true)} />}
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
      <ListShell />
    </AppProvider>
  )
}
