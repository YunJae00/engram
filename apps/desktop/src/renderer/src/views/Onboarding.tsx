import { Check, ExternalLink, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { EngineLoginDto, EngineStatusDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { apiErrorText } from '../lib/errorText.js'
import { faultKey } from '../../../shared/fault.js'
import { PROVIDER_NAME, ProviderIcon } from '../components/ProviderIcon.js'
import { Avatar, avatarFace } from '../components/Avatar.js'
import { InstallClaude } from '../components/InstallClaude.js'
import { useAccountProfiles } from '../lib/accountProfiles.js'
import { refreshAccountUsage, useAccountUsage } from '../lib/accountUsage.js'
import { useComposingGuard } from '../lib/composing.js'
import { connectionConfirmed, connectionLabel } from '../lib/connectionStatus.js'
import { t } from '../i18n.js'

export function Onboarding() {
  const profiles = useAccountProfiles()
  const CHECK_ERROR = t('onboard.checkError')
  const [step, setStep] = useState<1 | 2>(1)
  const [root, setRoot] = useState('')
  const [finishing, setFinishing] = useState(false)
  const [brains, setBrains] = useState<EngineStatusDto[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [checkFailed, setCheckFailed] = useState<string | null>(null)
  const [connecting, setConnecting] = useState<'claude' | 'codex' | null>(null)
  const [installing, setInstalling] = useState(false)
  const [logins, setLogins] = useState<EngineLoginDto[]>([])
  const usage = useAccountUsage()
  const revision = useRef(0)
  const checked = useRef(false)
  const signing = useRef(false)
  const completing = useRef(false)
  const ime = useComposingGuard()
  const primary = useRef<HTMLButtonElement>(null)
  const [name, setName] = useState('')
  const ready = brains.filter(connectionConfirmed)
  const limited = (id: 'claude' | 'codex') => usage.some(account => account.provider === id && account.profile === (profiles?.selected[id] ?? 'system') && (account.usage?.windows ?? []).some(window => (window.used ?? 0) >= 100 && (window.resetsAt === undefined || window.resetsAt > Date.now())))
  const chosen = (['claude', 'codex'] as const).find(id => ready.some(brain => brain.id === id))

  const loadBrains = async (fresh = false): Promise<EngineStatusDto[] | null> => {
    const at = ++revision.current
    if (!checked.current) setLoading(true)
    try { const states = await api.engineStates(fresh ? [] : undefined); if (at !== revision.current) return null; setBrains(states); setError(held => held === CHECK_ERROR ? '' : held); checked.current = true; return states }
    catch { if (at === revision.current) setError(CHECK_ERROR); return null }
    finally { if (at === revision.current) setLoading(false) }
  }
  useEffect(() => {
    void api.onboardDefaults().then(value => setRoot(held => held || value.defaultRoot)).catch(() => setError(t('onboard.suggestFailed')))
    void loadBrains()
    void refreshAccountUsage(true).catch(() => undefined)
    let heard = false
    void api.engineLogins().then(value => { if (!heard) setLogins(value) }).catch(() => undefined)
    const refocus = () => { if (!signing.current && !completing.current) void loadBrains(true) }
    window.addEventListener('focus', refocus)
    const off = api.onEvent(event => {
      if ((event.type === 'engines:changed' || event.type === 'engines:detected') && !signing.current) void loadBrains()
      if (event.type === 'engines:login') { heard = true; setLogins(held => [...held.filter(login => login.id !== event.login.id || login.profile !== event.login.profile), event.login]) }
    })
    return () => { window.removeEventListener('focus', refocus); off() }
  }, [])

  const connect = async (id: 'claude' | 'codex') => {
    if (signing.current) return
    signing.current = true; setConnecting(id); setError(''); setCheckFailed(null)
    try {
      const states = await loadBrains(true)
      if (states?.some(brain => brain.id === id && connectionConfirmed(brain))) return
      setError('')
      const result = await api.engineConnect(id)
      if (!result.ok) setError(result.message ? apiErrorText(result.message) : t('onboard.signInCancelled'))
    } catch (cause) { setError(apiErrorText(cause, 'onboard.signInUnfinished')) }
    finally { signing.current = false; setConnecting(null); await loadBrains() }
  }
  const finish = async () => {
    if (completing.current || signing.current || installing || loading || !root.trim() || !chosen || !name.trim()) return
    completing.current = true; setFinishing(true); setError(''); setCheckFailed(null)
    let unverified = false
    try {
      const states = await api.engineStates([chosen])
      const available = states.find(brain => brain.id === chosen && connectionConfirmed(brain))
      setBrains(held => [...held.filter(brain => brain.id !== chosen), ...states])
      if (!available) { unverified = true; throw new Error(t('onboard.notVerified')) }
      await api.settingsSet({ defaultEngine: chosen })
      await api.aiSelectionSet('filing', { engine: chosen, model: '' })
      await api.onboardComplete({ root: root.trim(), importFolder: null, teamUrl: null, firstCapture: null, personName: name.trim() })
    }
    catch (cause) { const message = unverified ? t('onboard.notVerified') : apiErrorText(cause, 'onboard.finishFailed'); completing.current = false; setFinishing(false); const aiFailed = unverified || /^(fault\.(ai|claude|signIn|connection)|connection\.)/.test(faultKey(String(cause)) ?? ''); setCheckFailed(aiFailed ? chosen ?? null : null); if (aiFailed) setStep(1); setError(message) }
  }
  const loginAction = (action: Promise<unknown>) => void action.catch(() => setError(t('onboard.loginWindowFailed')))

  return <div className="onboarding" data-testid="onboarding"><div className="onboard-card">
    <header className="onboard-head">
      <Avatar name="" seed="" {...avatarFace(undefined)} size={72} />
      <span className="onboard-dots" role="img" aria-label={t('onboard.stepOf', { step })} data-testid="onboard-dots" data-step={step}><i data-on={step === 1 || undefined} /><i data-on={step === 2 || undefined} /></span>
    </header>
    {step === 1 ? <section className="onboard-ai" data-testid="onboard-step-1">
      <h1>{t('onboard.aiTitle')}</h1>
      <p className="onboard-lead">{t('onboard.aiLead')}</p>
      <div className="onboard-providers" aria-busy={loading}>
        {(['claude', 'codex'] as const).map(id => {
          const state = brains.find(brain => brain.id === id)
          const login = logins.find(item => item.id === id && (item.profile ?? 'system') === (profiles?.selected[id] ?? 'system'))
          const connected = connectionConfirmed(state)
          const active = connecting === id
          return <div className="onboard-provider" key={id}>
            <ProviderIcon provider={id} size={24} />
            <div className="onboard-provider-info"><strong>{PROVIDER_NAME[id]}</strong>{active && <span role="status">{login?.phase === 'browser' ? t('onboard.finishInBrowser') : t('onboard.openingSignIn')}</span>}{!loading && !active && connected && limited(id) && <span role="status" data-testid={`onboard-limited-${id}`}>{t('onboard.limitFull')}</span>}{!loading && !active && !connected && state?.installed && <span>{connectionLabel(state, id)}</span>}</div>
            {active ? <div className="onboard-signing"><LoaderCircle size={18} className="computer-spinner" aria-label={t('onboard.signingIn')} /><button type="button" className="onboard-cancel" aria-label={t('onboard.cancelSignIn')} title={t('onboard.cancelSignIn')} onClick={() => loginAction(api.engineCancelLogin(id))}><X size={16} aria-hidden /></button></div> : loading ? <LoaderCircle size={18} className="computer-spinner" aria-label={t('onboard.checkingConnection')} /> : connected ? <span className={checkFailed === id ? 'setting-hint' : 'onboard-connected'} data-testid={`onboard-brain-${id}`} role="status">{checkFailed !== id && <Check size={15} aria-hidden />}{checkFailed === id ? t('onboard.checkFailed') : t('onboard.signedIn')}</span> : state?.conclusive === false ? <button className="secondary" disabled={finishing} onClick={() => { checked.current = false; void loadBrains() }}>{t('onboard.retryCheck')}</button> : id === 'claude' && state && !state.installed ? <InstallClaude onInstalled={() => void loadBrains()} onBusy={setInstalling} /> : <button className="secondary" data-testid={`onboard-connect-${id}`} disabled={!!connecting || !state?.installed || finishing || installing} onClick={() => void connect(id)}>{t('onboard.connect')}</button>}
            {active && login?.canOpen && <div className="onboard-login-actions"><button className="secondary" onClick={() => loginAction(api.engineOpenLogin(id))}><ExternalLink size={13} aria-hidden />{t('onboard.openBrowser')}</button></div>}
          </div>
        })}
      </div>
    </section> : <section className="onboard-ai" data-testid="onboard-step-2">
      <h1>{t('onboard.nameTitle')}</h1>
      <p className="onboard-lead">{t('onboard.nameLead')}</p>
      <label className="onboard-field"><span>{t('onboard.nameLabel')}</span><input autoFocus data-testid="onboard-name" value={name} maxLength={40} disabled={finishing} onChange={event => setName(event.target.value)} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onKeyDown={event => { if (event.key === 'Enter' && !event.repeat && !ime.blocks(event)) void finish() }} /></label>
      <p className="setting-hint" data-testid="onboard-app-use">{t('onboard.appUse')}</p>
    </section>}
    {error && <div className="onboard-fail" role="alert">{error}{step === 1 && <button className="secondary" data-testid="onboard-brains-retry" disabled={loading || !!connecting} onClick={() => { setError(''); void loadBrains() }}>{t('onboard.checkAgain')}</button>}</div>}
    <div className="onboard-actions">
      {step === 2 && <button className="secondary" disabled={finishing} onClick={() => { setError(''); setStep(1) }}>{t('onboard.back')}</button>}
      <button ref={primary} className="primary" data-testid={step === 1 ? 'onboard-ai-next' : 'onboard-finish'} disabled={step === 1 ? loading || !!connecting || installing || !chosen || !root.trim() : finishing || !chosen || !name.trim()} onClick={event => { if (event.detail > 1) return; if (step === 2) { void finish(); return } setError(''); setStep(2) }}>
        {step === 2 && finishing ? <><LoaderCircle size={14} className="computer-spinner" aria-hidden />{t('onboard.checkingAi')}</> : step === 2 ? t('onboard.finish') : t('onboard.continue')}
      </button>
    </div>
  </div></div>
}
