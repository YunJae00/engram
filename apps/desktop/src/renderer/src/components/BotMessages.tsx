import { Clock } from 'lucide-react'
import { memo, useId, type CSSProperties, type ReactNode } from 'react'
import type { BotMessage } from '../lib/botThreads.js'
import type { BotDto } from '../../../shared/types.js'
import { BotAvatar, useAvatarTheme } from './BotAvatar.js'
import { drawnBubbles, laterFiles, linkedFiles, restatedAnswers, staleLinks } from '../markdown.js'
import { ChatFiles } from './AnswerFiles.js'
import { BotWork } from './BotWork.js'
import { StreamingAnswer } from './StreamingAnswer.js'
import { ErrorAnswer, isProviderError } from './ErrorAnswer.js'
import { UserMessage } from './ChatAttachment.js'
import { ThinkingDots } from './Thinking.js'
import { threadLang, threadWords, type ThreadLang } from '../lib/threadLang.js'
import { sameTurn } from '../lib/sameTurn.js'
import { bubbleTime, dividerBefore, dividerLabel } from '../lib/timeDivider.js'
import { isRoom } from '../../../shared/rooms.js'
import { Face } from '../list/Face.js'

const failed = (message: BotMessage) => !!message.error || (message.role === 'assistant' && isProviderError(message.text))

export type Speaker = { id: string; name: string; avatar?: BotDto['avatar'] }
type TurnProps = { message: BotMessage; live: boolean; divider: string | null; lang: ThreadLang; anchor: string; work: readonly string[]; skipFiles: string; restated: boolean; speaker?: Speaker; time: string | null }

const SpeakerFace = ({ speaker }: { speaker: Speaker }) => isRoom(speaker.id) && !speaker.avatar ? <Face name={speaker.name} size={32} /> : <BotAvatar id={speaker.id} override={speaker.avatar} size={32} state="idle" theme={useAvatarTheme()} />

const MessageTurn = memo(function MessageTurn({ message: m, live, divider: label, lang, anchor, work, skipFiles, restated, speaker, time }: TurnProps) {
  const divider = label !== null && <div className="bubble-time-divider" role="separator">{label}</div>
  const stamp = time !== null && <time className="bubble-time" data-testid="bubble-time">{time}</time>
  if (m.role !== 'assistant') return <div className="bubble-turn mine">{divider}<div className={`bubble-msg user${m.scheduled ? ' scheduled' : ''}`}>
    {m.scheduled && <small className="bubble-scheduled" data-testid="bubble-scheduled"><Clock size={11} aria-hidden /> {threadWords(lang).scheduled}</small>}
    <UserMessage text={m.text} attachments={m.attachments} lang={lang} />
  </div>{stamp}</div>
  return <div className={`bubble-turn theirs${m.streaming || live ? ' live' : ''}${speaker ? ' run-start' : ''}`}>
    {divider}
    {speaker && <div className="bubble-speaker" data-testid="bubble-speaker"><SpeakerFace speaker={speaker} /><span>{speaker.name}</span></div>}
    <BotWork busy={live} lines={[...work]} lang={lang} />
    {failed(m)
      ? <div className="bubble-msg assistant error"><ErrorAnswer text={m.text} kind={m.errorKind} provider={m.provider} lang={lang} /></div>
      : !restated ? drawnBubbles(m, lang).map((bubble, index) => <div key={index} className="bubble-msg assistant" style={{ '--copy-anchor': `${anchor}-${index}` } as CSSProperties}>
          <StreamingAnswer text={bubble} done={!m.streaming} skipFiles={skipFiles} staleLinks={staleLinks(m)} />
        </div>) : null}
    {!!m.attachments?.length && <div className="bubble-msg assistant"><UserMessage text="" attachments={m.attachments} lang={lang} /></div>}
    {stamp}
  </div>
}, sameTurn)

const minute = (at: string | undefined): string => at?.slice(0, 16) ?? ''
const sender = (m: BotMessage | undefined): string => m ? m.role === 'assistant' ? `a:${m.by?.id ?? ''}` : 'u' : ''

export function BotMessages({ firstKey = 0, messages, bots = [], self, busy, typing, workLines, keptWork, children }: {
  firstKey?: number
  bots?: readonly BotDto[]
  self?: Speaker | undefined
  messages: BotMessage[]
  busy: boolean
  typing: boolean
  workLines: string[]
  keptWork: string[]
  children?: ReactNode
}) {
  const lastAssistant = messages.reduce((found, message, index) => message.role === 'assistant' ? index : found, -1)
  const lang = threadLang(messages)
  const anchorBase = `--copy-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const dividers = dividerBefore(messages), now = new Date(), skips = laterFiles(messages), restated = restatedAnswers(messages)
  return <ChatFiles.Provider value={linkedFiles(messages)}>
    {messages.map((m, i) => {
      const live = i === lastAssistant && busy && !m.by
      const known = m.by && bots.find(bot => bot.id === m.by!.id), speaker = m.by ? m.by.id === self?.id ? self : { id: m.by.id, name: known?.name.trim() || m.by.name, ...(known?.avatar ? { avatar: known.avatar } : {}) } : self
      const prev = messages[i - 1], next = messages[i + 1]
      const runStart = m.role === 'assistant' && (!!dividers[i] || sender(prev) !== sender(m))
      const runEnd = !next || sender(next) !== sender(m) || minute(next.at) !== minute(m.at)
      return <MessageTurn key={firstKey + i} message={m} live={live} divider={dividers[i] ? dividerLabel(m.at!, lang, now) : null} lang={lang} anchor={`${anchorBase}-${i}`}
        work={live ? workLines : m.work ?? (i === lastAssistant ? keptWork : [])} skipFiles={skips[i]!} restated={restated[i]!} {...(runStart && speaker ? { speaker } : {})} time={runEnd && m.at && !m.streaming ? bubbleTime(m.at, lang) : null} />
    })}
    {typing && <div className="typing-row" data-testid="bots-typing" role="status" aria-label={threadWords(lang).typing}>{self && <SpeakerFace speaker={self} />}<span className="typing-bubble"><ThinkingDots /></span></div>}
    {children}
  </ChatFiles.Provider>
}
