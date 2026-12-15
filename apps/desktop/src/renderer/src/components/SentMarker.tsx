import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { RoomPartState } from '../../../shared/ipc-types-1.js'
import type { SentMark } from 'core'
import { threadT, type ThreadLang } from '../lib/threadLang.js'
import { Avatar, avatarFace } from './Avatar.js'
import type { BotDto } from '../../../shared/types.js'

const STATE = { queued: 'sent.queued', running: 'sent.running', done: 'sent.done', partial: 'sent.partial', failed: 'sent.failed', waiting: 'sent.waiting', stopped: 'sent.stopped' } as const

function useSwap(state: RoomPartState): number {
  const seen = useRef(state), [swaps, setSwaps] = useState(0)
  useEffect(() => {
    if (seen.current === state) return
    seen.current = state
    setSwaps(count => count + 1)
  }, [state])
  return swaps
}

export function SentMarker({ mark, turn, state, lang, face, arrived, onOpen }: {
  mark: SentMark
  turn?: string | undefined
  state: RoomPartState
  lang: ThreadLang
  face?: BotDto['avatar']
  arrived: boolean
  onOpen?: () => void
}) {
  const tt = threadT(lang), swaps = useSwap(state)
  const status = tt(STATE[state])
  const count = mark.parts.length
  const name = mark.to ? mark.to.name : tt('sent.helpers', { n: mark.helpers ?? count })
  const label = mark.to ? tt('sent.open', { name: mark.to.name, state: status }) : undefined
  const body = <>
    <span>{tt('sent.sent')}</span>
    <span aria-hidden>{tt('sent.arrow')}</span>
    {mark.to && <Avatar name={mark.to.name} seed={mark.to.id} {...avatarFace(face)} size={20} />}
    <span className="sent-name">{name}</span>
    {mark.to && count > 1 && <span>{tt('sent.count', { n: count })}</span>}
    <span key={swaps} className="sent-state" data-testid="sent-status" data-motion={swaps ? 'swap' : undefined}>{state === 'running' && <i className="sent-dot" aria-hidden />}{state === 'done' && <Check size={12} aria-hidden />}<span aria-live="polite">{status}</span></span>
  </>
  return <div className={`sent-marker${arrived ? ' arrived' : ''}`} data-testid="sent-marker" data-state={state} {...turn ? { 'data-turn': turn } : {}}>
    {onOpen
      ? <button type="button" className="sent-chip" aria-label={label} onClick={onOpen}>{body}</button>
      : <div className="sent-chip" role="status">{body}</div>}
  </div>
}
