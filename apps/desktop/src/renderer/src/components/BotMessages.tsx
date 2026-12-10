import { Clock } from 'lucide-react'
import { Fragment, memo, useId, type CSSProperties, type ReactNode } from 'react'
import { failedTurnAsks, type BotMessage } from '../lib/botThreads.js'
import type { BotDto } from '../../../shared/types.js'
import { Avatar, avatarImage } from './Avatar.js'
import { drawnBubbles, laterFiles, linkedFiles, restatedAnswers, staleLinks } from '../markdown.js'
import { Answer } from './Answer.js'
import { ChatFiles } from './AnswerFiles.js'
import { BotWork } from './BotWork.js'
import { StreamingAnswer } from './StreamingAnswer.js'
import { ErrorAnswer, isProviderError } from './ErrorAnswer.js'
import { UserMessage } from './ChatAttachment.js'
import { ThinkingDots } from './Thinking.js'
import { threadLang, threadWords, type ThreadLang } from '../lib/threadLang.js'
import { sameTurn } from '../lib/sameTurn.js'
import { bubbleTime, dividerBefore, dividerLabel } from '../lib/timeDivider.js'

const failed = (message: BotMessage) => !!message.error || (message.role === 'assistant' && isProviderError(message.text))

export type Speaker = { id: string; name: string; avatar?: BotDto['avatar'] }
type TurnKind = 'bubble' | 'caption' | 'card' | 'pending'
type TurnProps = { message: BotMessage; kind: TurnKind; typing: string | null; live: boolean; divider: string | null; lang: ThreadLang; anchor: string; work: readonly string[]; skipFiles: string; speaker?: Speaker; time: string | null; names?: readonly string[] | undefined; past: boolean; onResend?: (() => void) | undefined }

const PENDING: BotMessage = { role: 'assistant', text: '', streaming: true }

function pendingAt(messages: readonly BotMessage[], busy: boolean): number {
  const tail = messages.at(-1)
  if (!busy || (tail?.role === 'assistant' && tail.text)) return -1
  const open = messages.reduce((found, message, index) => message.role === 'assistant' && message.streaming && !message.text ? index : found, -1)
  return open < 0 ? messages.length : open
}

function turnKinds(messages: readonly BotMessage[], pending: number): TurnKind[] {
  const said = new Set<string>()
  return messages.map((message, index) => {
    if (message.role !== 'assistant') { said.clear(); return 'card' }
    if (index === pending) return 'pending'
    if (!message.progress) return 'card'
    const who = message.by?.id ?? ''
    if (said.has(who)) return 'caption'
    said.add(who)
    return 'bubble'
  })
}

const MessageTurn = memo(function MessageTurn({ message: m, kind, typing, live, divider: label, lang, anchor, work, skipFiles, speaker, time, names, past, onResend }: TurnProps) {
  const divider = label !== null && <div className="bubble-time-divider" role="separator">{label}</div>
  const when = time ? { title: time, 'aria-description': time } : {}
  if (m.role !== 'assistant') return <div className="bubble-turn mine">{divider}<div className={`bubble-msg user${m.scheduled ? ' scheduled' : ''}`} {...when}>
    {m.scheduled && <small className="bubble-scheduled" data-testid="bubble-scheduled"><Clock size={11} aria-hidden /> {threadWords(lang).scheduled}</small>}
    <UserMessage text={m.text} attachments={m.attachments} lang={lang} names={names} />
  </div></div>
  return <div className={`bubble-turn theirs${m.streaming || live ? ' live' : ''}${speaker ? ' run-start' : ''}`}>
    {divider}
    {speaker && !(failed(m) && !work.length) && <div className="bubble-speaker" data-testid="bubble-speaker"><Avatar name={speaker.name} seed={speaker.id} image={avatarImage(speaker.avatar)} size={28} /><span>{speaker.name}</span></div>}
    <BotWork busy={live} lines={[...work]} lang={lang} />
    {failed(m)
      ? <div className={`bubble-failed${past ? ' past' : ''}`} data-testid="bubble-failed"><ErrorAnswer text={m.text} kind={m.errorKind} lang={lang} />{onResend && <button type="button" className="text-button" data-testid="bubble-resend" onClick={onResend}>{threadWords(lang).resend}</button>}</div>
      : kind === 'caption'
        ? <div className="bubble-caption" data-testid="bubble-caption" {...when}><Answer text={m.text} compact /></div>
        : (kind === 'pending' ? [''] : drawnBubbles(m, lang)).map(text => kind === 'pending'
          ? <div key="answer" className="bubble-msg assistant pending" data-testid="bots-typing" role="status" aria-label={typing ?? undefined}><ThinkingDots /></div>
          : <div key="answer" className="bubble-msg assistant" data-kind={kind} style={{ '--copy-anchor': anchor } as CSSProperties} {...when}>
            <StreamingAnswer text={text} done={!m.streaming} skipFiles={skipFiles} staleLinks={staleLinks(m)} />
          </div>)}
    {!!m.attachments?.length && <div className="bubble-msg assistant"><UserMessage text="" attachments={m.attachments} lang={lang} /></div>}
  </div>
}, sameTurn)

const sender = (m: BotMessage | undefined): string => m ? m.role === 'assistant' ? `a:${m.by?.id ?? ''}` : 'u' : ''

export function BotMessages({ firstKey = 0, messages, bots = [], self, busy, workLines, keptWork, names, onResend, after, children }: {
  firstKey?: number
  bots?: readonly BotDto[]
  self?: Speaker | undefined
  messages: BotMessage[]
  busy: boolean
  workLines: string[]
  keptWork: string[]
  names?: readonly string[]
  onResend?: () => void
  after?: (message: BotMessage) => ReactNode
  children?: ReactNode
}) {
  const pending = pendingAt(messages, busy)
  const shown = pending === messages.length ? [...messages, PENDING] : messages
  const lastAssistant = shown.reduce((found, message, index) => message.role === 'assistant' ? index : found, -1)
  const lang = threadLang(messages)
  const anchorBase = `--copy-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const dividers = dividerBefore(shown), now = new Date(), skips = laterFiles(shown), restated = restatedAnswers(shown), kinds = turnKinds(shown, pending)
  let before: BotMessage | undefined
  return <ChatFiles.Provider value={linkedFiles(messages)}>
    {shown.map((m, i) => {
      if (m.role === 'assistant' && kinds[i] !== 'pending' && (restated[i] || (!m.text.trim() && !m.attachments?.length && !failed(m)))) return null
      const live = i === lastAssistant && busy && !m.by
      const known = m.by && bots.find(bot => bot.id === m.by!.id), speaker = m.by ? m.by.id === self?.id ? self : { id: m.by.id, name: known?.name.trim() || m.by.name, ...(known?.avatar ? { avatar: known.avatar } : {}) } : self
      const runStart = m.role === 'assistant' && (!!dividers[i] || sender(before) !== sender(m))
      before = m
      return <Fragment key={firstKey + i}><MessageTurn message={m} kind={kinds[i]!} typing={kinds[i] === 'pending' ? `${speaker?.name ?? ''} ${threadWords(lang).typing}`.trim() : null} live={live} divider={dividers[i] ? dividerLabel(m.at!, lang, now) : null} lang={lang} anchor={`${anchorBase}-${i}`}
        work={live ? workLines : m.work ?? (i === lastAssistant ? keptWork : [])} skipFiles={skips[i]!} {...(runStart && speaker ? { speaker } : {})} time={m.at ? bubbleTime(m.at, lang) : null} names={m.role === 'user' ? names : undefined}
        past={shown.slice(i + 1).some(later => later.role === 'user')}
        onResend={!busy && i === shown.length - 1 && failed(m) && failedTurnAsks(shown, i).length > 0 ? onResend : undefined} />{after?.(m)}</Fragment>
    })}
    {children}
  </ChatFiles.Provider>
}
