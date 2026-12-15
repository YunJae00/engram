import { t } from '../i18n.js'
import { presenceKey, type Presence as State } from '../lib/presence.js'

export function Presence({ of, word }: { of: State; word?: boolean | string }) {
  const key = presenceKey(of)
  if (!key) return null
  const said = typeof word === 'string' ? word : word ? t(key) : ''
  return <>
    <i className="presence-dot" data-state={of} data-testid="presence-dot" aria-hidden />
    {said && <small className="presence-word" data-testid="presence-word">{said}</small>}
  </>
}
