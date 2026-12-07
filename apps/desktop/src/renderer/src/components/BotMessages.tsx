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
import { Thinking } from './Thinking.js'
import { threadLang, threadWords, type ThreadLang } from '../lib/threadLang.js'
import { sameTurn } from '../lib/sameTurn.js'
import { dividerBefore, dividerLabel } from '../lib/timeDivider.js'

const failed = (message: BotMessage) => !!message.error || (message.role === 'assistant' && isProviderError(message.text))

type Speaker = { id: string; name: string; avatar?: BotDto['avatar'] }
type TurnProps = { message: BotMessage; live: boolean; divider: string | null; lang: ThreadLang; anchor: string; work: readonly string[]; skipFiles: string; restated: boolean; speaker?: Speaker }

const MessageTurn = memo(function MessageTurn({ message: m, live, divider: label, lang, anchor, work, skipFiles, restated, speaker }: TurnProps) {
  const theme = useAvatarTheme()
  const divider = label !== null && <div className="bubble-time-divider">{label}</div>
  if (m.role !== 'assistant') return <div className="bubble-turn">{divider}<div className={`bubble-msg user${m.scheduled ? ' scheduled' : ''}`}>
    {m.scheduled && <small className="bubble-scheduled" data-testid="bubble-scheduled"><Clock size={11} aria-hidden /> {threadWords(lang).scheduled}</small>}
    <UserMessage text={m.text} attachments={m.attachments} lang={lang} />
  </div></div>
  return <div className={`bubble-turn${m.streaming || live ? ' live' : ''}`}>
    {divider}
    {speaker && <div className="bubble-speaker" data-testid="bubble-speaker"><BotAvatar id={speaker.id} override={speaker.avatar} size={20} state="idle" theme={theme} /><span>{speaker.name}</span></div>}
    <BotWork busy={live} lines={[...work]} lang={lang} />
    {failed(m)
      ? <div className="bubble-msg assistant error"><ErrorAnswer text={m.text} kind={m.errorKind} provider={m.provider} lang={lang} /></div>
      : !restated ? drawnBubbles(m, lang).map((bubble, index) => <div key={index} className={`bubble-msg assistant${m.checking ? ' checking' : ''}`} style={{ '--copy-anchor': `${anchor}-${index}` } as CSSProperties}>
          <StreamingAnswer text={bubble} done={!m.streaming} skipFiles={skipFiles} staleLinks={staleLinks(m)} />
        </div>) : null}
    {!!m.attachments?.length && <div className="bubble-msg assistant"><UserMessage text="" attachments={m.attachments} lang={lang} /></div>}
  </div>
}, sameTurn)

export function BotMessages({ firstKey = 0, messages, bots = [], busy, status, since, workLines, keptWork, children }: {
  firstKey?: number
  bots?: readonly BotDto[]
  messages: BotMessage[]
  busy: boolean
  status: string
  since?: number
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
      const known = m.by && bots.find(bot => bot.id === m.by!.id), speaker = m.by && { id: m.by.id, name: known?.name.trim() || m.by.name, ...(known?.avatar ? { avatar: known.avatar } : {}) }
      return <MessageTurn key={firstKey + i} message={m} live={live} divider={dividers[i] ? dividerLabel(m.at!, lang, now) : null} lang={lang} anchor={`${anchorBase}-${i}`}
        work={live ? workLines : m.work ?? (i === lastAssistant ? keptWork : [])} skipFiles={skips[i]!} restated={restated[i]!} {...(speaker ? { speaker } : {})} />
    })}
    {busy && <div className="chat-status-line" data-testid="bots-typing"><Thinking label={status} since={since} testId="bots-thinking" total={threadWords(lang).total} /></div>}
    {children}
  </ChatFiles.Provider>
}
