import { ExternalLink, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { EngineLoginDto, EngineStatusDto } from '../../../shared/types.js'
import { api, apiErrorText } from '../api.js'
import { PROVIDER_NAME, ProviderIcon } from './ProviderIcon.js'
import { InstallClaude } from './InstallClaude.js'
import { AccountProfiles } from './AccountProfiles.js'
import type { AccountProfiles as Profiles } from '../../../shared/account-profiles.js'
import { useAccountProfiles } from '../lib/accountProfiles.js'
import { connectionConfirmed, connectionLabel, visibleLoginMessage } from '../lib/connectionStatus.js'
import { t } from '../i18n.js'
import { KeyConnection } from './KeyConnection.js'
import { SettingsItem, SettingsGroup } from './SettingsLayout.js'

export function EngineSettings() {
  const [states, setStates] = useState<EngineStatusDto[] | null>(null)
  const [logins, setLogins] = useState<EngineLoginDto[]>([])
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState(false)
  const [managing, setManaging] = useState<'claude' | 'codex' | null>(null)
  const profiles: Profiles | null = useAccountProfiles()
  useEffect(() => {
    let alive = true
    let revision = 0
    let probe = 0
    const refresh = () => {
      const at = ++probe
      for (const id of ['claude', 'codex'] as const) {
        const timer = window.setTimeout(() => { if (alive && at === probe) setStates(prior => [...(prior ?? []).filter(state => state.id !== id), { id, installed: true, loggedIn: false, conclusive: false }]) }, 16_000)
        void api.engineStates([id]).then(next => {
          if (alive && at === probe) setStates(prior => [...(prior ?? []).filter(state => state.id !== id), next.find(state => state.id === id) ?? { id, installed: false, loggedIn: false }])
        }).catch(() => { if (alive && at === probe) { setStates(prior => [...(prior ?? []).filter(state => state.id !== id), { id, installed: true, loggedIn: false, conclusive: false }]); setError(t('settingsUi.checkConnectionsFailed')) } }).finally(() => window.clearTimeout(timer))
      }
    }
    refresh()
    void api.engineLogins().then((next) => { if (alive && revision === 0) setLogins(next) }).catch(() => {})
    const off = api.onEvent((event) => {
      if (event.type === 'settings:changed' || event.type === 'accounts:changed') setChecked(false)
      if (event.type === 'engines:login') {
        revision++
        setLogins((prior) => [...prior.filter((one) => one.id !== event.login.id || one.profile !== event.login.profile), event.login])
        if (['connected', 'idle', 'error'].includes(event.login.phase)) refresh()
      }
      if (event.type === 'accounts:changed') { setStates(null); refresh() }
      if (event.type === 'engines:detected' || event.type === 'engines:changed' || event.type === 'engine:health') refresh()
    })
    return () => { alive = false; off() }
  }, [attempt])
  const run = (operation: Promise<unknown>) => { setError(''); void operation.catch(() => setError(t('settingsUi.didNotFinish'))) }
  const check = async () => {
    if (checking) return
    setChecking(true); setChecked(false); setError('')
    try { await api.aiCheck(); setChecked(true); setAttempt(value => value + 1) }
    catch (cause) { setError(apiErrorText(cause instanceof Error ? cause.message : String(cause))) }
    finally { setChecking(false) }
  }
  return (
    <SettingsGroup title={t('settingsUi.groupAi')} testId="settings-ai">
      {(['claude', 'codex'] as const).map((id) => {
        const state = states?.find((one) => one.id === id)
        const login = logins.find((one) => one.id === id && (one.profile ?? 'system') === (profiles?.selected[id] ?? 'system'))
        const pending = login?.phase === 'opening' || login?.phase === 'browser'
        const connected = connectionConfirmed(state)
        const name = PROVIDER_NAME[id]
        const profileName = profiles?.profiles.find(profile => profile.id === profiles.selected[id])?.name ?? t('model.systemAccount')
        const status = pending ? login.phase === 'opening' ? t('settingsUi.startingSignIn') : t('settingsUi.finishSigningIn') : connectionLabel(state, id)
        const notInstalled = id === 'claude' && state && !state.installed
        const notice = visibleLoginMessage(connected, login?.message)
        return (
          <section key={id} className="engine-connection" data-provider={id} role="group" aria-label={t('settingsUi.connectionOf', { name })}>
            <header className="engine-head">
              <ProviderIcon provider={id} size={22} />
              <span className="engine-name">
                <strong>{name}</strong>
                <span className="engine-status" data-connected={connected && !pending} data-testid={`brain-${id}-status`} role="status">{(pending || !state) && <LoaderCircle size={12} className="computer-spinner" aria-hidden />}{status}</span>
              </span>
              <span className="engine-actions">
                {pending ? <>
                  {login.canOpen && <button className="secondary" onClick={() => run(api.engineOpenLogin(id))}><ExternalLink size={13} aria-hidden /> {t('settingsUi.openBrowser')}</button>}
                  <button className="secondary" data-testid={`brain-${id}-cancel`} onClick={() => run(api.engineCancelLogin(id))}>{t('settingsUi.cancel')}</button>
                </> : connected ? <button className="secondary" data-testid={`brain-${id}-disconnect`} onClick={() => run(api.engineDisconnect(id).then(() => { setLogins((prior) => prior.filter((one) => one.id !== id)); setAttempt((value) => value + 1) }))}>{t('settingsUi.disconnect')}</button>
                  : state?.conclusive === false && state.healthReason !== 'auth' ? <button className="secondary" onClick={() => setAttempt(value => value + 1)}>{t('settingsUi.retryConnection')}</button>
                    : notInstalled ? <InstallClaude onInstalled={() => setAttempt(value => value + 1)} />
                      : <button className="primary" data-testid={`brain-${id}-connect`} disabled={!state?.installed} onClick={() => run(api.engineConnect(id))}>{t('banner.login')}</button>}
              </span>
            </header>
            {notice && <p className="engine-message" role="status">{notice}</p>}
            <SettingsItem title={t('settingsUi.account')} description={profileName} below={managing === id && <AccountProfiles provider={id} />}>
              {!pending && <button type="button" className="secondary" data-testid={`brain-${id}-accounts`} aria-expanded={managing === id} aria-label={t('model.manageAccounts', { provider: name })} onClick={() => setManaging(open => open === id ? null : id)}>{t('settingsUi.manageAccounts2')}</button>}
            </SettingsItem>
            {!pending && <KeyConnection key={`${id}:${profiles?.selected[id]}:${attempt}`} provider={id} onChanged={() => setAttempt(value => value + 1)} />}
          </section>
        )
      })}
      <SettingsItem title={t('settingsUi.test')} description={checked ? t('settingsUi.filingAnswered') : undefined}
        below={error && <div role="alert" className="engine-message">{error} <button className="secondary" onClick={() => { setError(''); setAttempt((value) => value + 1) }}>{t('settingsUi.retry')}</button></div>}>
        <button type="button" className="secondary" disabled={checking} data-testid="ai-check-filing" onClick={() => void check()}>{checking ? <><LoaderCircle size={14} className="computer-spinner" aria-hidden />{t('settingsUi.checking')}</> : t('settingsUi.test')}</button>
      </SettingsItem>
    </SettingsGroup>
  )
}
