import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { RoomPartState } from '../../../shared/ipc-types-1.js'
import { threadT, type ThreadLang, type ThreadTranslate } from '../lib/threadLang.js'
import { activityLabel } from '../lib/pendingStatus.js'
import { cardHead, CAUSE_KEY, type CardRow } from '../lib/sentTurn.js'
import { api } from '../api.js'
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

function JobRow({ job, row, tt, face }: { job: string; row: CardRow; tt: ThreadTranslate; face?: BotDto['avatar'] }) {
  const swaps = useSwap(row.state), [open, setOpen] = useState(false)
  const named = row.who ? row.owner ? tt('sent.friendBot', { owner: row.owner, name: row.who.name }) : row.who.name : tt('sent.helper', { n: row.helper ?? 1 })
  const name = row.depth ? tt('sent.passed', { name: named }) : named
  const step = row.state === 'running' && row.step ? activityLabel(tt, [`${row.step}: `]) : ''
  return <li className="job-row" data-testid="job-row" data-part={row.id} data-state={row.state} data-depth={row.depth} {...row.asked ? { 'data-asked': row.asked } : {}}>
    <button type="button" className="job-chip" aria-expanded={open} disabled={!row.brief} onClick={() => setOpen(was => !was)}>
      {row.who && <Avatar name={row.who.name} seed={row.who.id} {...avatarFace(face)} size={20} />}
      <span className="job-name">{name}</span>
      {row.covers && <span className="job-covers">{row.covers}</span>}
      <span aria-hidden>·</span>
      <span key={swaps} className="job-state" data-testid="job-state" data-motion={swaps ? 'swap' : undefined}>{row.state === 'running' && <i className="job-dot" aria-hidden />}{row.state === 'done' && <Check size={12} aria-hidden />}<span aria-live="polite">{tt(row.asked ? ASKED[row.asked] : STATE[row.state])}</span></span>
    </button>
    {step && <p className="job-step" data-testid="job-step">{step}</p>}
    {(row.cause || row.retry) && <p className="job-step" data-testid="job-cause">{row.cause && row.cause !== 'stopped' ? `${tt(CAUSE_KEY[row.cause])} ` : ''}{row.retry && <button type="button" className="text-button" data-testid="job-retry" onClick={() => void api.retryPart(job, row.id).catch(() => undefined)}>{tt('request.retry')}</button>}</p>}
    {open && <div className="sent-brief" data-testid="job-brief"><p>{row.brief}</p></div>}
  </li>
}

export function JobCard({ job, rows, lang, bots, arrived, turn }: { job: string; rows: readonly CardRow[]; lang: ThreadLang; bots: readonly BotDto[]; arrived: boolean; turn?: string | undefined }) {
  const tt = threadT(lang), head = cardHead(rows)
  return <div className={`job-card${arrived ? ' arrived' : ''}`} data-testid="job-card" data-job={job} {...turn ? { 'data-turn': turn } : {}}>
    {head && <p className="job-head" data-testid="job-head" role="status">{tt('sent.head', head)}</p>}
    <ul className="job-rows">{rows.map(row => <JobRow key={row.key} job={job} row={row} tt={tt} face={bots.find(bot => bot.id === row.who?.id)?.avatar} />)}</ul>
  </div>
}
