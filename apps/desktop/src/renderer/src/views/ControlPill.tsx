import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { DesktopControlStatusDto } from '../../../shared/desktop.js'
import { api } from '../api.js'
import { MascotMark } from '../components/Avatar.js'
import { t } from '../i18n.js'

if (typeof document !== 'undefined') {
  document.getElementById('boot')?.remove()
  document.body.classList.add('control-host')
}

let current: DesktopControlStatusDto = { state: 'idle' }
let generation = 0
const listeners = new Set<() => void>()

function commit(next: DesktopControlStatusDto): void {
  current = next
  generation += 1
  for (const listener of listeners) listener()
}

export function primeControlStatus(): Promise<void> {
  const seen = generation
  return api.desktopOverlayStatus().then(
    (status) => {
      if (generation === seen) commit(status)
    },
    (error: unknown) => console.error('control pill status', error),
  )
}

export function watchControlStatus(listener: () => void): () => void {
  listeners.add(listener)
  const off = api.onEvent((event) => {
    if (event.type === 'desktop:control') commit(event.control)
  })
  return () => {
    listeners.delete(listener)
    off()
  }
}

function snapshot(): DesktopControlStatusDto {
  return current
}

export function ControlPill() {
  const currentStatus = useSyncExternalStore(watchControlStatus, snapshot, snapshot)
  const visible = currentStatus.state === 'running' || (currentStatus.state === 'paused' && currentStatus.resumable === true)
  const lastVisible = useRef(currentStatus)
  if (visible) lastVisible.current = currentStatus
  const status = lastVisible.current
  useEffect(() => {
    void primeControlStatus()
  }, [])

  const running = status.state === 'running'
  const paused = status.state === 'paused' && status.resumable === true
  if (!running && !paused) return null
  return (
    <div className="control-pill-stage" data-visible={visible} aria-hidden={!visible}>
      <div className="control-pill" data-testid="control-pill" data-state={running ? 'running' : 'paused'} data-engine={status.engine ?? 'default'}>
        <span className="control-pill-mark">
          <MascotMark size={24} />
        </span>
        <div className="control-pill-copy">
          {running ? (
            <>
              <strong>{status.application ? t('pill.atWork', { app: status.application.name }) : t('pill.using')}</strong>
              <span>{t(status.application ? 'pill.mouseYours' : status.inputActive === false ? 'pill.planning' : 'pill.takeOver')}</span>
            </>
          ) : (
            <>
              <strong>{t('pill.tookOver')}</strong>
              <span>{t('pill.waiting')}</span>
            </>
          )}
        </div>
        {paused && (
          <button type="button" disabled={!visible} className="control-pill-resume" data-testid="overlay-resume" onClick={() => void api.desktopControlResume()}>
            {t('pill.resume')}
          </button>
        )}
        <button type="button" disabled={!visible} className="control-pill-stop" data-testid="overlay-stop" onClick={() => void api.desktopControlStop()}>
          {t('bubble.stop')}
        </button>
      </div>
    </div>
  )
}
