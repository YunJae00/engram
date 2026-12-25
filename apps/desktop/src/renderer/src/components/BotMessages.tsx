import { Clock, Reply } from 'lucide-react'
import { createPortal } from 'react-dom'
import { MessageMenu, copyMessage } from './MessageMenu.js'
import { Fragment, cloneElement, isValidElement, memo, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { failedTurnAsks, type BotMessage, type SpeakerWork } from '../lib/botThreads.js'
import type { BotDto } from '../../../shared/types.js'
import { messageWords } from 'core/src/attached-names'
import { isStep } from '../../../shared/bot-state.js'
import { Avatar, avatarFace } from './Avatar.js'
import { drawnBubbles, laterFiles, linkedFiles, staleLinks } from '../markdown.js'
import { ChatFiles } from '../lib/docTabs.js'
import { StreamingAnswer } from './StreamingAnswer.js'
import { ErrorAnswer, isProviderError } from './ErrorAnswer.js'
import { UserMessage } from './ChatAttachment.js'
import type { Callable } from '../lib/mentionHelp.js'
import { ActivityLine } from './ActivityLine.js'
import { JobCard } from './JobCard.js'
import { ApprovalRow } from './ApprovalRow.js'
import { cardRows, partEnd, partNote, partOf } from '../lib/sentTurn.js'
import type { RoomJobsDto, RoomPartDto } from '../../../shared/ipc-types-1.js'
import { api } from '../api.js'
import { activityLabel } from '../lib/pendingStatus.js'
import { threadLang, threadT, threadWords, type ThreadLang } from '../lib/threadLang.js'
import { sameTurn } from '../lib/sameTurn.js'
import { added, arrival, arrivedAt, type Arrival } from '../lib/arrival.js'
import { bubbleTime, dividerBefore, dividerLabel, runEnds } from '../lib/timeDivider.js'
import { eventLine, lateReply } from '../lib/roomLines.js'
import { motionMs } from '../lib/motion.js'

const failed = (message: BotMessage) => !!message.error || (message.role === 'assistant' && isProviderError(message.text))
const withRise = (node: ReactNode, rise: boolean): ReactNode => rise && isValidElement<{ className?: string }>(node) && /\broom-state\b/.test(String(node.props.className ?? '')) ? cloneElement(node as ReactElement<{ 'data-motion'?: string }>, { 'data-motion': 'rise' }) : node

export type Speaker = { id: string; name: string; avatar?: BotDto['avatar'] }
type TurnKind = 'card' | 'pending'
type Quote = { id: string; name: string; text: string }
type TurnProps = { quote?: Quote | undefined; onReply?: ((id: string) => void) | undefined; message: BotMessage; kind: TurnKind; activity: string | null; live: boolean; arrived: boolean; divider: string | null; lang: ThreadLang; anchor: string; skipFiles: string; speaker?: Speaker; who?: Speaker | undefined; stepping?: boolean; time: string | null; stamp: boolean; roster?: readonly Callable[] | undefined; past: boolean; onResend?: ((failure: BotMessage) => void) | undefined; wait?: 'queued' | 'unresolved' | undefined; fold: boolean }

const quoteLine = (text: string): string => (text.split('\n').find(line => line.trim()) ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_\x60#>|]/g, '').trim()
const showTurn = (id: string): void => {
  const target = document.querySelector<HTMLElement>(`[data-msg="${CSS.escape(id)}"]`)
  target?.scrollIntoView({ block: 'center', behavior: motionMs('--motion') ? 'smooth' : 'auto' })
  target?.focus({ preventScroll: true })
}

export function replyQuote(messages: readonly BotMessage[], id: string, bots: readonly BotDto[], self: Speaker | undefined, lang: ThreadLang): Quote | undefined {
  const target = messages.find(one => one.id === id)
  if (!target) return undefined
  const name = target.role === 'user' ? threadT(lang)('reply.me') : target.by ? bots.find(bot => bot.id === target.by!.id)?.name.trim() || target.by.name : self?.name.trim() ?? ''
  return { id, name, text: quoteLine(messageWords(target.text, target.attachments)) }
}

function QuoteLine({ quote }: { quote: Quote }) {
  return <button type="button" className="bubble-quote" data-testid="bubble-quote" onClick={() => showTurn(quote.id)}><span className="bubble-quote-name">{quote.name}</span><span className="bubble-quote-text">{quote.text}</span></button>
}

const PENDING: BotMessage = { role: 'assistant', text: '', streaming: true }
const FOOT = -Infinity

function pendingAt(messages: readonly BotMessage[], busy: boolean): number {
  const open = messages.reduce((found, message, index) => message.role === 'assistant' && message.streaming && !message.by ? index : found, -1)
  if (!busy) return -1
  return open >= 0 && !messages[open]!.text.trim() ? open : messages.length
}

const turnKinds = (messages: readonly BotMessage[], pending: number): TurnKind[] =>
  messages.map((message, index) => index === pending || (message.by && message.streaming && !message.text.trim()) ? 'pending' : 'card')

function RequestLine({ message: m, speaker, lang, arrived, part }: { message: BotMessage; speaker: Speaker; lang: ThreadLang; arrived: boolean; part: RoomPartDto | undefined }) {
  const tt = threadT(lang), end = partEnd(part), steps = [...new Set((part?.steps ?? []).map(kind => activityLabel(tt, [`${kind}: `])))]
  return <div className={`request-line${arrived ? ' arrived' : ''}`} data-testid="request-line" {...(m.key ? { 'data-turn': m.key } : {})}>
    <div className="request-chip">
      <Avatar name={speaker.name} seed={speaker.id} {...avatarFace(speaker.avatar)} size={20} />
      <span className="request-from">{tt('request.from', { name: speaker.name })}</span>
    </div>
    <div className="sent-brief" data-testid="request-brief"><p>{m.text}</p></div>
    {steps.length > 0 && <ul className="request-steps" data-testid="request-steps">{steps.map(step => <li key={step}>{step}</li>)}</ul>}
    {(end || part?.retry) && <p className="request-outcome" role="status">{end && <span data-testid="request-outcome">{tt(end)}</span>}{part?.retry && <button type="button" className="text-button" data-testid="request-retry" onClick={() => void api.retryPart(m.job!, part.id).catch(() => undefined)}>{tt('request.retry')}</button>}</p>}
  </div>
}

function HeardLine({ heard, turn, lang, arrived }: { heard: NonNullable<BotMessage['heard']>; turn?: string | undefined; lang: ThreadLang; arrived: boolean }) {
  const [open, setOpen] = useState(false), t = threadT(lang)
  return <div className={`request-line${arrived ? ' arrived' : ''}`} data-testid="request-line" data-heard={heard.state} {...(turn ? { 'data-turn': turn } : {})}>
    <button type="button" className="request-chip" aria-expanded={open} onClick={() => setOpen(was => !was)}>
      <span className="request-from">{t('heard.from', { name: heard.from })}</span>
      <span className="job-state" data-testid="heard-state">{t(`heard.${heard.state}`)}</span>
    </button>
    {open && <div className="sent-brief" data-testid="heard-brief"><UserMessage text={heard.question} attachments={heard.files} lang={lang} />{heard.answer !== undefined && <p data-testid="heard-answer">{heard.answer}</p>}</div>}
  </div>
}

function foldAt(drawn: HTMLElement): 'fits' | 'folded' {
  drawn.style.maxHeight = ''
  if (drawn.scrollHeight <= drawn.clientHeight + 1) return 'fits'
  const top = drawn.getBoundingClientRect().top, limit = top + drawn.clientHeight + 0.5
  const walker = document.createTreeWalker(drawn, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT), range = document.createRange()
  let cut = top
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const inRow = !!node.parentElement?.closest('tr')
    if (node instanceof Element ? !node.matches('tr, img, hr') : inRow) continue
    if (!(node instanceof Element)) range.selectNodeContents(node)
    for (const line of node instanceof Element ? [node.getBoundingClientRect()] : range.getClientRects()) if (line.height > 0 && line.bottom <= limit) cut = Math.max(cut, line.bottom)
  }
  drawn.style.maxHeight = `${cut - top}px`
  return 'folded'
}

function Fold({ label, children }: { label: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null), [state, setState] = useState<'fits' | 'folded' | 'open'>('fits')
  useLayoutEffect(() => {
    const drawn = box.current!
    if (state === 'open') { drawn.style.maxHeight = ''; return }
    const fit = (): void => setState(foldAt(drawn))
    fit()
    const resized = new ResizeObserver(fit)
    resized.observe(drawn)
    return () => resized.disconnect()
  })
  return <>
    <div ref={box} className={state === 'open' ? 'bubble-fold open' : 'bubble-fold'} data-testid="bubble-fold" data-fold={state}>{children}</div>
    {state === 'folded' && <button type="button" className="text-button bubble-unfold" data-testid="bubble-unfold" onClick={() => setState('open')}>{label}</button>}
  </>
}

const MessageTurn = memo(function MessageTurn({ quote, onReply, message: m, kind, activity, live, arrived, divider: label, lang, anchor, skipFiles, speaker, who, stepping, time, stamp, roster, past, onResend, wait, fold }: TurnProps) {
  const divider = label !== null && <div className="bubble-time-divider" role="separator">{label}</div>
  const when = time ? { title: time, 'aria-description': time } : {}
  const clock = stamp && time && <time className="bubble-stamp" data-testid="bubble-stamp" dateTime={m.at}>{time}</time>
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const menus = kind === 'card' && !m.streaming && !failed(m)
  const reply = { ...m.id ? { 'data-msg': m.id } : {}, ...menus ? { tabIndex: -1, onContextMenu: (event: MouseEvent) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }) } } : m.id ? { tabIndex: -1 } : {} }
  const menuBox = menu && createPortal(<MessageMenu at={menu} lang={lang} onCopy={() => copyMessage(m)} onReply={onReply && m.id ? () => onReply(m.id!) : undefined} onClose={() => setMenu(null)} />, document.body)
  const replyButton = onReply && m.id && <button type="button" className="bubble-reply" data-testid="bubble-reply" aria-label={threadT(lang)('reply.action')} title={threadT(lang)('reply.action')} onClick={() => onReply(m.id!)}><Reply size={13} aria-hidden /></button>
  if (m.role !== 'assistant') return <div className={`bubble-turn mine${arrived ? ' arrived' : ''}`} {...reply}>{divider}{quote && <QuoteLine quote={quote} />}<div className={`bubble-msg user${m.scheduled ? ' scheduled' : ''}${wait === 'queued' ? ' waiting' : ''}`} style={{ '--copy-anchor': anchor } as CSSProperties} {...(m.key ? { 'data-turn': m.key } : {})} {...when}>
    {m.scheduled && <small className="bubble-scheduled" data-testid="bubble-scheduled"><Clock size={11} aria-hidden /> {threadWords(lang).scheduled}</small>}
    <UserMessage text={m.text} attachments={m.attachments} lang={lang} roster={roster} />
    {replyButton}
  </div>{clock}{wait && <p className="inbox-note" role="status" data-testid="inbox-note" data-state={wait}>{threadT(lang)(wait === 'queued' ? 'inbox.queuedUser' : 'inbox.unresolved')}</p>}{menuBox}</div>
  return <div className={`bubble-turn theirs${m.streaming || live ? ' live' : ''}${arrived ? ' arrived' : ''}${speaker ? ' run-start' : ''}`} {...reply}>
    {divider}
    {speaker && <div className="bubble-speaker" data-testid="bubble-speaker"><Avatar name={speaker.name} seed={speaker.id} {...avatarFace(speaker.avatar)} size={28} state={kind === 'pending' ? stepping ? 'working' : 'thinking' : undefined} /><span>{speaker.name}</span></div>}
    {failed(m)
      ? <div className={`bubble-failed${past ? ' past' : ''}`} data-testid="bubble-failed"><ErrorAnswer text={m.text} kind={m.errorKind} lang={lang} />{onResend && <button type="button" className="text-button" data-testid="bubble-resend" onClick={() => onResend(m)}>{threadWords(lang).resend}</button>}</div>
      : kind === 'pending'
        ? <ActivityLine label={activity ?? ''} face={speaker ? undefined : who && <Avatar name={who.name} seed={who.id} {...avatarFace(who.avatar)} size={28} state={stepping ? 'working' : 'thinking'} />} />
        : drawnBubbles(m, lang).map(text => <div key="answer" className="bubble-msg assistant" style={{ '--copy-anchor': anchor } as CSSProperties} {...when}>
            {fold ? <Fold label={threadT(lang)('bubble.unfold')}><StreamingAnswer text={text} done={!m.streaming} skipFiles={skipFiles} staleLinks={staleLinks(m)} roster={roster} /></Fold> : <StreamingAnswer text={text} done={!m.streaming} skipFiles={skipFiles} staleLinks={staleLinks(m)} roster={roster} />}
            {replyButton}
          </div>)}
    {!!m.attachments?.length && <div className="bubble-msg assistant"><UserMessage text="" attachments={m.attachments} lang={lang} /></div>}
    {clock}
    {menuBox}
  </div>
}, sameTurn)

const sender = (m: BotMessage | undefined): string => m ? m.role === 'assistant' ? `a:${m.by?.id ?? ''}` : 'u' : ''

export function BotMessages({ firstKey = 0, scope, group = false, messages, bots = [], self, busy, workLines, awaitingModel = false, speakers = {}, waiting = [], roster, onResend, onReply, after, foot, children, jobs = { jobs: [] }, makers = [] }: {
  firstKey?: number
  scope?: string | undefined
  group?: boolean
  bots?: readonly BotDto[]
  self?: Speaker | undefined
  messages: BotMessage[]
  busy: boolean
  workLines: string[]
  awaitingModel?: boolean
  speakers?: Readonly<Record<string, SpeakerWork>>
  waiting?: readonly string[]
  roster?: readonly Callable[]
  onResend?: (failure: BotMessage) => void
  onReply?: ((id: string) => void) | undefined
  after?: (message: BotMessage) => ReactNode
  foot?: ReactNode
  children?: ReactNode
  jobs?: RoomJobsDto
  makers?: readonly string[]
}) {
  const open = useRef<Arrival | null>(null), notes = useRef<Arrival | null>(null)
  const pending = pendingAt(messages, busy)
  const making = makers.filter(id => id !== self?.id && !messages.some(message => message.by?.id === id && message.streaming && !message.text.trim())).map((id): BotMessage => ({ ...PENDING, by: { id, name: '' } }))
  const shown = [...messages, ...pending === messages.length ? [PENDING] : [], ...making]
  const kinds = turnKinds(shown, pending)
  open.current = arrival(open.current, scope, firstKey + messages.length, kinds.flatMap((kind, index) => kind === 'pending' ? [firstKey + index] : []))
  const trailing = shown.map(message => after?.(message))
  notes.current = added(notes.current, scope, [...trailing.flatMap((note, index) => note ? [] : [firstKey + index]), ...foot ? [] : [FOOT]])
  const lastAssistant = shown.reduce((found, message, index) => message.role === 'assistant' && !message.sent && !message.card ? index : found, -1)
  const lang = threadLang(messages)
  const anchorBase = `--copy-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const dividers = dividerBefore(shown), now = new Date(), skips = laterFiles(shown)
  const turnAt = shown.map((m, i) => !m.sent && !m.event && !m.card && !(m.role === 'user' && m.by) && !(m.role === 'assistant' && kinds[i] !== 'pending' && (m.progress || (!m.text.trim() && !m.attachments?.length && !failed(m)))))
  const runEnd = runEnds(shown, shown.map((m, i) => (turnAt[i]! && kinds[i] !== 'pending' && !m.streaming) || (!m.sent && !m.event && m.role === 'user' && !!m.by)), dividers, sender)
  let before: BotMessage | undefined
  return <ChatFiles.Provider value={linkedFiles(messages)}>
    {shown.map((m, i) => {
      if (m.sent) {
        const job = m.sent.job, marks = shown.flatMap(one => one.sent?.job === job ? [one.sent] : [])
        if (marks[0] !== m.sent) return null
        return <JobCard key={firstKey + i} job={job} turn={m.key} rows={cardRows(marks, jobs.jobs.find(one => one.id === job))} lang={lang} bots={bots} arrived={arrivedAt(open.current, firstKey + i)} />
      }
      if (m.role === 'user' && m.by) {
        const known = bots.find(bot => bot.id === m.by!.id), note = partNote(m, jobs)
        before = m
        return <Fragment key={firstKey + i}><RequestLine message={m} speaker={{ id: m.by.id, name: known?.name.trim() || m.by.name, ...(known?.avatar ? { avatar: known.avatar } : {}) }} lang={lang} arrived={arrivedAt(open.current, firstKey + i)} part={partOf(m, jobs)} />{note && <p className="sent-quiet" role="status" data-testid="sent-quiet">{threadT(lang)(note)}</p>}</Fragment>
      }
      if (m.heard) return <HeardLine key={firstKey + i} heard={m.heard} turn={m.key} lang={lang} arrived={arrivedAt(open.current, firstKey + i)} />
      if (m.card) return <ApprovalRow key={firstKey + i} mark={m.card} t={threadT(lang)} arrived={arrivedAt(open.current, firstKey + i)} />
      if (m.event) return <p key={firstKey + i} className="room-event" role="note" data-testid="room-event">{eventLine(m.event, threadT(lang))}</p>
      if (!turnAt[i]) return null
      const live = i === lastAssistant && busy && !m.by
      const known = m.by && bots.find(bot => bot.id === m.by!.id), speaker = m.by ? m.by.id === self?.id ? self : { id: m.by.id, name: known?.name.trim() || m.by.name, ...(known?.avatar ? { avatar: known.avatar } : {}) } : self
      const lane = m.by ? speakers[m.by.id] ?? { lines: [], awaiting: false } : { lines: workLines, awaiting: awaitingModel }
      const runStart = m.role === 'assistant' && (!!dividers[i] || sender(before) !== sender(m))
      before = m
      const arrived = arrivedAt(open.current, firstKey + i), noted = arrived || arrivedAt(notes.current, firstKey + i)
      return <Fragment key={firstKey + i}>{lateReply(shown, i) && <p className="late-reply" data-testid="late-reply">{threadT(lang)('group.lateReply')}</p>}<MessageTurn {...m.role === 'user' && m.re ? { quote: replyQuote(shown, m.re, bots, self, lang) } : {}} onReply={kinds[i] === 'card' && !m.streaming && !failed(m) ? onReply : undefined} message={m} kind={kinds[i]!} activity={kinds[i] === 'pending' ? activityLabel(threadT(lang), lane.lines, lane.awaiting, speaker?.name.trim()) : null} {...kinds[i] === 'pending' ? { who: speaker, stepping: lane.lines.some(isStep) } : {}} live={live} arrived={arrived} divider={dividers[i] ? dividerLabel(m.at!, lang, now) : null} lang={lang} anchor={`${anchorBase}-${i}`}
        skipFiles={skips[i]!} {...(runStart && speaker ? { speaker } : {})} time={m.at ? bubbleTime(m.at, lang) : null} stamp={runEnd[i]!} roster={roster}
        fold={group && !jobs.jobs.some(job => m.key?.startsWith(`${job.id}:`))} past={shown.slice(i + 1).some(later => later.role === 'user')} wait={m.role !== 'user' ? undefined : m.unresolved ? 'unresolved' : m.inbox && !m.aside && waiting.includes(m.inbox) ? 'queued' : undefined}
        onResend={!busy && failed(m) && failedTurnAsks(shown, i).length > 0 ? onResend : undefined} />{trailing[i] && <div className={noted ? 'turn-after arrived' : 'turn-after'}>{withRise(trailing[i], noted)}</div>}</Fragment>
    })}
    {foot && <div className={arrivedAt(notes.current, FOOT) ? 'turn-after arrived' : 'turn-after'}>{withRise(foot, arrivedAt(notes.current, FOOT))}</div>}
    {children}
  </ChatFiles.Provider>
}
