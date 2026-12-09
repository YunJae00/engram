import { useState } from 'react'
import type { FirstSetupDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { t, type StringKey } from '../i18n.js'

const STEP = { ai: 'setup.ai', map: 'setup.map', filing: 'setup.filing', retrying: 'setup.filing', done: 'setup.done' } as const satisfies Record<FirstSetupDto['phase'], StringKey>

const pauseKey = (reason = ''): StringKey =>
  /outage|not answering|stream|resting/i.test(reason) ? 'setup.pauseOutage'
    : /quota|limit/i.test(reason) ? 'setup.pauseLimit'
      : /auth|log ?in|sign/i.test(reason) ? 'setup.pauseSignIn'
        : /failed|deferred/i.test(reason) ? 'setup.pauseSome'
          : 'setup.pauseSilent'

export function setupShare(status: FirstSetupDto): number {
  if (status.phase === 'ai') return 0.03
  if (status.phase === 'map') return 0.08
  if (status.phase === 'done') return 1
  return 0.1 + 0.9 * (status.total > 0 ? status.done / status.total : 0)
}

export function FirstSetup({ status }: { status: FirstSetupDto }) {
  const [skipping, setSkipping] = useState(false)
  const paused = status.phase === 'retrying', share = setupShare(status)
  const counted = (status.phase === 'filing' || paused) && status.total > 0
  return <div className="setup-bar" data-testid="first-setup" role="status">
    <div className="setup-bar-line">
      <span data-testid="first-setup-step" data-phase={status.phase}>{t(STEP[status.phase])}{counted && <em>{status.done} / {status.total}</em>}</span>
      {paused && <button type="button" className="text-button" data-testid="first-setup-skip" disabled={skipping} onClick={() => { setSkipping(true); void api.firstSetupSkip().catch(() => setSkipping(false)) }}>{t('setup.background')}</button>}
    </div>
    {paused && <p className="setup-bar-pause" data-testid="first-setup-retrying">{t(pauseKey(status.reason))}</p>}
    <div className="setup-bar-track" data-paused={paused || undefined} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}><span style={{ width: `${share * 100}%` }} /></div>
  </div>
}
