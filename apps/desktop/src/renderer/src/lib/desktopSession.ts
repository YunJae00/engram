import { useSyncExternalStore } from 'react'
import type { DesktopBindingDto, DesktopControlStatusDto } from '../../../shared/desktop.js'
import { syncAppPreviewStreams } from './appPreviewStream.js'
import { api } from '../api.js'

type DesktopSurface = 'browser' | 'computer'
interface Snapshot {
  available: boolean | null
  controlSupported: boolean | null
  bindings: DesktopBindingDto[]
  control: DesktopControlStatusDto | null
  error: string
  surfaces: Record<string, DesktopSurface>
}
let snapshot: Snapshot = { available: null, controlSupported: null, bindings: [], control: null, error: '', surfaces: {} }
const listeners = new Set<() => void>()
let unlisten: (() => void) | undefined
let polling: ReturnType<typeof setInterval> | undefined
let revision = 0
let controlEvents = 0

function publish(next: Partial<Snapshot>): void {
  if (next.bindings) syncAppPreviewStreams(next.bindings, () => publish({}))
  snapshot = { ...snapshot, ...next }
  for (const listener of listeners) listener()
}
export function desktopError(error: unknown): string {
  return error instanceof Error ? error.message : 'Computer access could not be updated. Try again.'
}
export async function refreshDesktop(): Promise<void> {
  const request = ++revision, heard = controlEvents
  const unlessNewer = (control: DesktopControlStatusDto): Partial<Snapshot> => heard === controlEvents ? { control } : {}
  try {
    const available = await api.desktopAvailable()
    if (request !== revision) return
    if (!available) { publish({ available: false, controlSupported: false, bindings: [], ...unlessNewer({ state: 'idle' }), error: '' }); return }
    const [bindings, control, engines] = await Promise.all([api.desktopBindings(), api.desktopControlStatus(), api.engines()])
    const engine = engines.find((item) => item.id === 'claude') ?? (engines.length === 1 && engines[0]?.id === 'mock' ? engines[0] : undefined)
    const controlSupported = Boolean(engine?.installed && engine.loggedIn && engine.desktopToolIsolation === true)
    if (request === revision) publish({ available, controlSupported, bindings, ...unlessNewer(control), error: '' })
  } catch (error) {
    if (request === revision) publish({ controlSupported: false, error: desktopError(error) })
  }
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    unlisten = api.onEvent((event) => {
      if (event.type === 'settings:changed' || event.type === 'engines:changed' || event.type === 'engines:detected') { publish({ controlSupported: null }); void refreshDesktop() }
      else if (event.type === 'desktop:changed') void refreshDesktop()
      else if (event.type === 'desktop:control') { controlEvents++; publish({ control: event.control }) }
    })
    void refreshDesktop()
    polling = setInterval(() => {
      if (snapshot.control && snapshot.control.state !== 'idle') void refreshDesktop()
    }, 2000)
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) { unlisten?.(); unlisten = undefined; clearInterval(polling); polling = undefined; revision++ }
  }
}
export function useDesktopSession(): Snapshot { return useSyncExternalStore(subscribe, () => snapshot) }
export async function stopComputerControl(): Promise<void> {
  try { await api.desktopControlStop() }
  finally { await refreshDesktop() }
}
