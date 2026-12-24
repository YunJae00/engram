import { useEffect, useState } from 'react'
import type { AppSettingsDto, UpdateCheckDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { useLeaving } from '../lib/useLeaving.js'
import { useEscape } from '../lib/useEscape.js'
import { useDimmedTitleBar } from '../lib/useDimmedTitleBar.js'
import { useApp } from '../state.js'
import { EngineSettings } from '../components/EngineSettings.js'
import { SettingsStatus } from '../components/SettingsStatus.js'
import { DialogHeader } from '../components/DialogHeader.js'
import { SettingsLoading } from '../components/SettingsLoading.js'
import { AppearanceSettings } from '../components/AppearanceSettings.js'
import { Keys, SettingsGroup, SettingsItem } from '../components/SettingsLayout.js'
import { SHORTCUT_MODS } from '../i18n.js'
import { ResetSettings } from '../components/ResetSettings.js'

const READY_WAIT_MS = 8_000

export function SettingsView({ onClose }: { onClose(): void }) {
  const { showToast, t } = useApp()
  const [settings, setSettings] = useState<AppSettingsDto | null>(null)
  const [version, setVersion] = useState<string | null>(null)
  const [update, setUpdate] = useState<UpdateCheckDto | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(true)
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [shortcutTaken, setShortcutTaken] = useState(false)

  useEffect(() => {
    let alive = true
    setCheckingUpdate(true)
    const loads = [
      api.settingsGet().then((value) => { if (alive) { setSettings(held => held ?? value); setReady(true) } }).catch(() => { if (alive) setReady(true) }),
      api.appVersion().then(setVersion),
      api.voiceShortcutTaken().then(value => { if (alive) setShortcutTaken(value) }),
      api.updateCheck().then(value => { if (alive) setUpdate(value) })
        .catch(() => { if (alive) setUpdate({ state: 'error', message: t('settingsUi.updateCheckFailed'), selfInstalls: false }) })
        .finally(() => { if (alive) setCheckingUpdate(false) }),
    ]
    void Promise.allSettled(loads).then(() => { if (alive) setReady(true) })
    const fallback = setTimeout(() => setReady(true), READY_WAIT_MS)
    const off = api.onEvent((event) => {
      if (event.type === 'settings:changed') setSettings(event.settings)
      if (event.type === 'update:changed') setUpdate(event.update)
    })
    return () => {
      alive = false
      clearTimeout(fallback)
      off()
    }
  }, [attempt])

  useEffect(() => {
    if (update?.state !== 'downloading') return
    const timer = setInterval(() => void api.updateState().then(setUpdate).catch(() => {}), 2000)
    return () => clearInterval(timer)
  }, [update?.state])

  useEscape(onClose)
  useDimmedTitleBar()
  const [, scrim] = useLeaving<HTMLDivElement>('--motion')

  const shown = ready ? settings : null, failed = ready && !settings
  const setTheme = (theme: NonNullable<AppSettingsDto['theme']>) => {
    const previous = settings?.theme
    setSettings(value => value && { ...value, theme })
    void api.settingsSet({ theme }).catch((err: unknown) => {
      setSettings(value => value && { ...value, theme: previous })
      showToast(t('toast.settingsFailed', { reason: String((err as Error).message ?? err).slice(0, 120) }))
    })
  }

  return (
    <div ref={scrim} className="sheet-scrim" onClick={onClose}>
      <div className="sheet settings-sheet" onClick={(e) => e.stopPropagation()} data-testid={shown ? 'settings-view' : 'settings-loading'} role="dialog" aria-label={t('settings.title')} aria-modal="true" aria-busy={!shown && !failed}>
        {!shown ? <SettingsLoading failed={failed} onClose={onClose} onRetry={() => { setReady(false); setAttempt((value) => value + 1) }} /> : <>
          <DialogHeader closeLabel={t('settingsUi.close')} onClose={onClose}>{t('settings.title')}</DialogHeader>
          <div className="settings-panel">
            <SettingsGroup title={t('settingsUi.appearance')} testId="settings-theme"><AppearanceSettings value={shown.theme} onChange={setTheme} /></SettingsGroup>
            <SettingsGroup title={t('settingsUi.groupShortcut')} testId="settings-shortcut">
              <SettingsItem title={t('settingsUi.voice')} description={t(shortcutTaken ? 'settingsUi.voiceTaken' : 'settingsUi.voiceHint')}><Keys keys={[...SHORTCUT_MODS, t('settingsUi.keySpace')]} /></SettingsItem>
            </SettingsGroup>
            <EngineSettings />
            <SettingsGroup title={t('settingsUi.groupReset')} testId="settings-start-fresh"><ResetSettings /></SettingsGroup>
            <SettingsGroup title={t('settingsUi.groupAbout')} testId="settings-about">
              <SettingsStatus checkingUpdate={checkingUpdate} update={update} version={version} onCheckingUpdate={setCheckingUpdate} onUpdate={setUpdate} />
            </SettingsGroup>
          </div>
        </>}
      </div>
    </div>
  )
}
