import { useEffect, useState } from 'react'
import type { SetupItem } from '../../../shared/voice-setup.js'
import { api } from '../api.js'
import { SHORTCUT_MODS, t } from '../i18n.js'
import { setupLine } from '../lib/voicePill.js'
import { KeyConnection } from './KeyConnection.js'
import { Keys, SettingsGroup, SettingsItem } from './SettingsLayout.js'

export function VoiceSettings() {
  const [missing, setMissing] = useState<SetupItem[] | null>(null)
  const [taken, setTaken] = useState(false)
  useEffect(() => {
    let alive = true
    const read = () => {
      void api.setupMissing().then(items => { if (alive) setMissing(items) }).catch(() => undefined)
      void api.voiceShortcutTaken().then(value => { if (alive) setTaken(value) }).catch(() => undefined)
    }
    read()
    window.addEventListener('focus', read)
    const off = api.onEvent(event => { if (event.type === 'speech:fetch' || event.type === 'engines:changed') read() })
    return () => { alive = false; window.removeEventListener('focus', read); off() }
  }, [])
  const first = missing?.[0]
  return <SettingsGroup title={t('settingsUi.computerUse')} testId="settings-voice">
    <SettingsItem testId="settings-voice-status" title={t('settingsUi.computerStatus')} description={missing === null ? t('settingsUi.loading') : first ? setupLine(t, first) : t('settingsUi.ready')}>
      {first?.kind === 'permission' && <button type="button" className="secondary" data-testid="settings-voice-fix" onClick={() => void api.desktopPermissionPane(first.name).catch(() => undefined)}>{t('setup.openSettings')}</button>}
      {first?.kind === 'speech' && first.percent === null && <button type="button" className="secondary" data-testid="settings-voice-fix" onClick={() => void api.toggleVoice().catch(() => undefined)}>{t('voice.open')}</button>}
    </SettingsItem>
    <SettingsItem testId="settings-shortcut" title={t('settingsUi.voice')} description={t(taken ? 'settingsUi.voiceTaken' : 'settingsUi.voiceHint')}><Keys keys={[...SHORTCUT_MODS, t('settingsUi.keySpace')]} /></SettingsItem>
    <KeyConnection provider="hands" />
  </SettingsGroup>
}
