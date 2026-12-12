import { useEffect, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { api } from '../api.js'
import type { PermissionCardDto } from '../../../shared/types.js'
import { useEntered } from '../lib/arrival.js'
import { DecisionCard } from './DecisionCard.js'
import { Leaving } from './Leaving.js'

export interface PermissionHeld { lane: string; card: PermissionCardDto | null }

export function usePermissionCard(lane: string): PermissionHeld | undefined {
  const [held, setHeld] = useState<PermissionHeld>()
  useEffect(() => {
    let heard = false
    const off = api.onPermissionCard((from, next) => { if (from === lane) { heard = true; setHeld({ lane, card: next }) } })
    void api.desktopPermissionCard(lane).catch(() => null).then(next => { if (!heard) setHeld({ lane, card: next }) })
    return () => { heard = true; off() }
  }, [lane])
  return held?.lane === lane ? held : undefined
}

export function PermissionCard({ lane, held }: { lane: string; held: PermissionHeld | undefined }) {
  const card = held?.card ?? null
  const entered = useEntered(held ? lane : undefined, card ? [card.permission] : []).length > 0
  return <Leaving scope={lane}>{card && (
    <div key={card.permission} lang={card.lang}>
      <DecisionCard entered={entered} testId="permission-card" tone="info" icon={<ShieldAlert size={14} />} label={card.label} title={card.title} sub={card.why}
        actions={<button className="primary" data-testid="permission-card-open" onClick={() => void api.desktopPermissionPane(card.permission).catch(() => undefined)}>{card.button}</button>} />
    </div>
  )}</Leaving>
}
