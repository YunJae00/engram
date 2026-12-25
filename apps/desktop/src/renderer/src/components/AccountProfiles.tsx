import { useEffect, useState } from 'react'
import { Check, LoaderCircle } from 'lucide-react'
import type { AccountProfileState, AccountProvider } from '../../../shared/account-profiles.js'
import type { EngineLoginDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { apiErrorText } from '../lib/errorText.js'
import { useAccountProfiles } from '../lib/accountProfiles.js'
import { useAccountUsage } from '../lib/accountUsage.js'
import { UsageSummary } from './AccountUsage.js'
import { connectionConfirmed, connectionLabel } from '../lib/connectionStatus.js'
import { t } from '../i18n.js'

export function AccountProfiles({ provider }: { provider: AccountProvider }) {
  const profiles = useAccountProfiles(), usage = useAccountUsage()
  const [states, setStates] = useState<AccountProfileState[]>([]), [logins, setLogins] = useState<EngineLoginDto[]>([])
  const [name, setName] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false), [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true, revision = 0
    const refresh = () => { const at = ++revision; void api.accountProfileStates().then(value => { if (alive && at === revision) setStates(value) }).catch(error => { if (alive) setError(apiErrorText(error)) }) }
    refresh(); void api.engineLogins().then(value => { if (alive) setLogins(value) }).catch(() => { if (alive) setError(t('settingsUi.signInProgressFailed')) })
    const off = api.onEvent(event => {
      if (event.type === 'accounts:changed' || event.type === 'engine:health') refresh()
      if (event.type === 'engines:login') {
        setLogins(rows => [...rows.filter(row => row.id !== event.login.id || row.profile !== event.login.profile), event.login])
        if (['connected', 'idle', 'error'].includes(event.login.phase)) refresh()
      }
    })
    return () => { alive = false; off() }
  }, [attempt])
  const act = async (work: () => Promise<unknown>) => { if (busy) return; setBusy(true); setError(''); try { await work() } catch (error) { setError(apiErrorText(error)) } finally { setBusy(false) } }
  const connect = (id: string) => { setError(''); void api.engineConnect(provider, id).then(result => { if (!result.ok && result.message) setError(apiErrorText(result.message)) }).catch(error => setError(apiErrorText(error))) }
  const rows = [{ id: 'system', name: t('model.systemAccount') }, ...(profiles?.profiles.filter(row => row.provider === provider) ?? [])]
  return <div className="account-panel" role="group" aria-label={t('settingsUi.accountProfiles')} aria-busy={busy} data-testid={`accounts-${provider}`}>
    <div className="account-profile-list">{rows.map(row => {
      const state = states.find(value => value.provider === provider && value.id === row.id)
      const login = logins.find(value => value.id === provider && (value.profile ?? 'system') === row.id)
      const pending = login?.phase === 'opening' || login?.phase === 'browser'
      const connected = connectionConfirmed(state)
      const current = profiles?.selected[provider] === row.id
      const limits = usage.find(value => value.provider === provider && value.profile === row.id)
      return <section key={row.id} className="account-profile-row" data-selected={current} aria-label={row.name}>
        <header><div><strong>{row.name}{current && <span className="account-selected">{t('settingsUi.selected')}</span>}</strong><small>{pending ? t('settingsUi.finishSignIn') : connectionLabel(state, provider)}</small></div>
          {pending ? <div className="engine-actions">{login.canOpen && <button className="secondary" onClick={() => void act(() => api.engineOpenLogin(provider, row.id))}>{t('settingsUi.openBrowser')}</button>}<button className="secondary" onClick={() => void act(() => api.engineCancelLogin(provider, row.id))}>{t('settingsUi.cancelSignIn')}</button></div>
            : connected ? <button className="secondary" disabled={busy || current} onClick={() => void act(() => api.accountProfileUse(provider, row.id))}>{current ? <><Check size={14} aria-hidden />{t('settingsUi.current')}</> : t('settingsUi.useAccount')}</button>
              : state?.conclusive === false && state.healthReason !== 'auth' ? <button className="secondary" disabled={busy} onClick={() => setAttempt(value => value + 1)}>{t('settingsUi.retryCheck')}</button> : <button className="secondary" disabled={busy || !state?.installed} onClick={() => connect(row.id)}>{!state ? <LoaderCircle size={14} className="spin" aria-hidden /> : t('model.connect')}</button>}
        </header>
        {connected && <UsageSummary usage={limits?.usage ?? null} />}
      </section>
    })}</div>
    <form onSubmit={event => { event.preventDefault(); void act(async () => { await api.accountProfileAdd(provider, name); setName(''); setAttempt(value => value + 1) }) }}><input aria-label={t('settingsUi.newAccountLabel')} placeholder={t('settingsUi.accountPlaceholder')} maxLength={60} value={name} disabled={busy} onChange={event => setName(event.target.value)} /><button className="secondary" disabled={busy || !name.trim()}>{t('settingsUi.addAccount')}</button></form>
    <p className="setting-hint">{t('settingsUi.signInOnce')}</p>
    {error && <p role="alert" className="engine-message">{error}</p>}
  </div>
}
