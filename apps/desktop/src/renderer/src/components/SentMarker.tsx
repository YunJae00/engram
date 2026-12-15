import { Check } from 'lucide-react'
import type { RoomPartState } from '../../../shared/ipc-types-1.js'
import type { SentMark } from 'core'
import { threadT, type ThreadLang } from '../lib/threadLang.js'
import { Avatar, avatarFace } from './Avatar.js'
import type { BotDto } from '../../../shared/types.js'

const STATE = { queued: 'sent.queued', running: 'sent.running', done: 'sent.done', partial: 'sent.partial', failed: 'sent.failed', waiting: 'sent.waiting', stopped: 'sent.stopped' } as const

export function SentMarker({ mark, state, lang, face, arrived, onOpen }: {
  mark: SentMark
  state: RoomPartState
  lang: ThreadLang
  face?: BotDto['avatar']
  arrived: boolean
  onOpen?: () => void
}) {
  const tt = threadT(lang)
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
    <span className="sent-state" data-testid="sent-status">{state === 'running' && <i className="sent-dot" aria-hidden />}{state === 'done' && <Check size={12} aria-hidden />}{status}</span>
  </>
  return <div className={`sent-marker${arrived ? ' arrived' : ''}`} data-testid="sent-marker" data-state={state}>
    {onOpen
      ? <button type="button" className="sent-chip" aria-label={label} onClick={onOpen}>{body}</button>
      : <div className="sent-chip" role="status">{body}</div>}
  </div>
}
