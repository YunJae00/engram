import { LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { BrainConnectionDto, BrainConnectionProvider, ConnectionCode, ConnectionTarget } from '../../../shared/types.js'
import { api } from '../api.js'
import { t, type StringKey } from '../i18n.js'
import { SettingsItem } from './SettingsLayout.js'
import { PROVIDER_NAME } from './ProviderIcon.js'

const ADDRESS_HINT = 'https://…'
const WIRE_NAME: Record<BrainConnectionProvider, string> = { claude: 'Anthropic Messages', codex: 'OpenAI Responses' }

const HINT: Record<ConnectionTarget, StringKey> = {
  claude: 'settingsUi.hintClaude',
  codex: 'settingsUi.hintCodex',
  hands: 'settingsUi.hintHands',
}

export function KeyConnection({ provider, onChanged }: { provider: ConnectionTarget; onChanged?: () => void }) {
  const [current, setCurrent] = useState<BrainConnectionDto | null | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [baseUrl, setBaseUrl] = useState(''), [key, setKey] = useState(''), [model, setModel] = useState('')
  const [wire, setWire] = useState<BrainConnectionProvider>('claude')
  const [busy, setBusy] = useState(false), [error, setError] = useState<ConnectionCode | null>(null), [answered, setAnswered] = useState(false)
  const hands = provider === 'hands'
  useEffect(() => {
    let alive = true
    void api.brainConnectionGet(provider).then((value) => { if (alive) { setCurrent(value); if (value) { setBaseUrl(value.baseUrl); setModel(value.model); if (value.wire) setWire(value.wire) } } }).catch(() => { if (alive) setCurrent(null) })
    return () => { alive = false }
  }, [provider])
  const input = () => ({ baseUrl, key, model, ...(hands ? { wire } : {}) })
  const run = async (work: () => Promise<ConnectionCode | null>) => {
    if (busy) return
    setBusy(true); setError(null); setAnswered(false)
    try { setError(await work()) }
    catch { setError('failed') }
    finally { setBusy(false) }
  }
  const save = () => run(async () => {
    const next = await api.brainConnectionSet(provider, input())
    if ('error' in next) return next.error
    setCurrent(next); setKey(''); setOpen(false); onChanged?.()
    return null
  })
  const test = () => run(async () => {
    const result = await api.brainConnectionTest(provider, input())
    if ('error' in result) return result.error
    setAnswered(true)
    return null
  })
  const remove = () => run(async () => {
    await api.brainConnectionClear(provider)
    setCurrent(null); setBaseUrl(''); setModel(''); setKey(''); onChanged?.()
    return null
  })
  if (current === undefined) return null
  const title = t(hands ? 'settingsUi.decisionModel' : 'settingsUi.apiKey')
  const summary = current ? `${current.usable ? t(hands ? 'settingsUi.decisionOwn' : 'settingsUi.keySaved') : t('settingsUi.keyUnavailable')} · ${current.baseUrl}${current.model ? ` · ${current.model}` : ''}${current.keyHint ? ` · ${t('settingsUi.keyHint', { hint: current.keyHint })}` : ''}` : t(hands ? 'settingsUi.decisionDefault' : 'settingsUi.shortKey')
  return <div className="key-connection" data-saved={!!current}><SettingsItem testId={`key-connection-${provider}`} title={title} description={open ? undefined : summary}
    below={open && <form className="key-connection-form" onSubmit={(event) => { event.preventDefault(); void save() }} aria-label={hands ? title : t('settingsUi.providerApiKey', { name: PROVIDER_NAME[provider] })}>
      <p className="setting-hint">{t(HINT[provider])}</p>
      {!hands && <p className="setting-hint">{t('settingsUi.keyAccountOnly')}</p>}
      <p className="setting-hint">{t('settingsUi.creditsNote')} {t('settingsUi.convSent')}</p>
      {hands && <label>{t('settingsUi.wire')}<select value={wire} onChange={(event) => setWire(event.target.value === 'codex' ? 'codex' : 'claude')} data-testid={`key-connection-${provider}-wire`}>
        <option value="claude">{WIRE_NAME.claude}</option>
        <option value="codex">{WIRE_NAME.codex}</option>
      </select></label>}
      <label>{t('settingsUi.address')}<input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder={ADDRESS_HINT} autoComplete="off" spellCheck={false} data-testid={`key-connection-${provider}-url`} /></label>
      <label>{t('settingsUi.apiKey')}<input type="password" value={key} onChange={(event) => setKey(event.target.value)} placeholder={current ? t('settingsUi.enterKeyAgain') : t('settingsUi.pasteKey')} autoComplete="off" data-testid={`key-connection-${provider}-key`} /></label>
      <label>{t('settingsUi.model')}<input value={model} onChange={(event) => setModel(event.target.value)} placeholder={t('settingsUi.modelId')} required autoComplete="off" spellCheck={false} data-testid={`key-connection-${provider}-model`} /></label>
      <div className="engine-actions">
        <button type="submit" className="primary" disabled={busy} data-testid={`key-connection-${provider}-save`}>{busy ? <><LoaderCircle size={13} className="spin" aria-hidden /> {t('settingsUi.checking')}</> : t('model.connect')}</button>
        <button type="button" className="secondary" disabled={busy} data-testid={`key-connection-${provider}-test`} onClick={() => void test()}>{t('settingsUi.test')}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => { setOpen(false); setError(null); setAnswered(false); setKey('') }}>{t('settingsUi.cancel')}</button>
      </div>
      {answered && <p role="status" className="setting-hint" data-testid={`key-connection-${provider}-answered`}>{t('settingsUi.answered')}</p>}
      {error && <p role="alert" className="engine-message">{t(`connection.${error}`)}</p>}
    </form>}>
    {!open && (current ? <>
      <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(true)}>{t('settingsUi.change')}</button>
      <button type="button" className="secondary" data-testid={`key-connection-${provider}-remove`} disabled={busy} onClick={() => void remove()}>{t('settingsUi.remove')}</button>
    </> : <button type="button" className="secondary" data-testid={`key-connection-${provider}-open`} onClick={() => setOpen(true)}>{t(hands ? 'settingsUi.decisionOwn' : 'settingsUi.useApiKey')}</button>)}
  </SettingsItem></div>
}
