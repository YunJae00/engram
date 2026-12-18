import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { RoomPartDto, RoomPartState } from '../../../shared/ipc-types-1.js'
import type { SentMark } from 'core'
import { threadT, type ThreadLang } from '../lib/threadLang.js'
import { activityLabel } from '../lib/pendingStatus.js'
import { Avatar, avatarFace } from './Avatar.js'
import type { BotDto } from '../../../shared/types.js'

const STATE = { queued: 'sent.queued', running: 'sent.running', done: 'sent.done', partial: 'sent.partial', failed: 'sent.failed', waiting: 'sent.waiting', stopped: 'sent.stopped' } as const
const ASKED = { sending: 'sent.sending', away: 'sent.away', answering: 'sent.answering', owner: 'sent.owner', answered: 'sent.answered', refused: 'sent.refused', undelivered: 'sent.undelivered' } as const

function useSwap(state: RoomPartState): number {
  const seen = useRef(state), [swaps, setSwaps] = useState(0)
  useEffect(() => {
    if (seen.current === state) return
    seen.current = state
    setSwaps(count => count + 1)
  }, [state])
  return swaps
}

export function SentMarker({ mark, turn, state, lang, face, arrived, briefs, work, friend }: {
  mark: SentMark
  friend?: Pick<RoomPartDto, 'owner' | 'asked'> | undefined
  turn?: string | undefined
  state: RoomPartState
  lang: ThreadLang
  face?: BotDto['avatar']
  arrived: boolean
  briefs: readonly string[]
  work: readonly string[]
}) {
  const tt = threadT(lang), swaps = useSwap(state), [open, setOpen] = useState(false)
  const status = tt(friend?.asked ? ASKED[friend.asked] : STATE[state])
  const count = mark.parts.length
  const name = mark.to ? friend?.owner ? tt('sent.friendBot', { owner: friend.owner, name: mark.to.name }) : mark.to.name : tt('sent.helpers', { n: mark.helpers ?? count })
  const [before, after] = tt(friend ? 'sent.asked' : 'sent.given', { name: '\u0000' }).split('\u0000')
  const line = state === 'running' && work.length ? activityLabel(tt, work) : ''
  return <div className={`sent-marker${arrived ? ' arrived' : ''}`} data-testid="sent-marker" data-state={state} {...friend?.asked ? { 'data-asked': friend.asked } : {}} {...turn ? { 'data-turn': turn } : {}}>
    <button type="button" className="sent-chip" aria-expanded={open} onClick={() => setOpen(was => !was)}>
      {mark.to && <Avatar name={mark.to.name} seed={mark.to.id} {...avatarFace(face)} size={20} />}
      <span>{before}<span className="sent-name">{name}</span>{after}</span>
      {mark.to && count > 1 && <span>{tt('sent.count', { n: count })}</span>}
      <span aria-hidden>·</span>
      <span key={swaps} className="sent-state" data-testid="sent-status" data-motion={swaps ? 'swap' : undefined}>{state === 'running' && <i className="sent-dot" aria-hidden />}{state === 'done' && <Check size={12} aria-hidden />}<span aria-live="polite">{status}</span></span>
    </button>
    {line && <p className="sent-line" data-testid="sent-line">{line}</p>}
    {open && <div className="sent-brief" data-testid="sent-brief">{briefs.map((text, at) => <p key={at}>{text}</p>)}</div>}
  </div>
}
