import { CircleHelp } from 'lucide-react'
import { useRef, type KeyboardEvent as ReactKey } from 'react'
import type { BotMessage } from '../lib/botThreads.js'
import { threadT, type ThreadLang } from '../lib/threadLang.js'
import { DecisionCard } from './DecisionCard.js'
import { renderMarkdown } from '../lib/markdown.js'
import { Leaving } from './Leaving.js'
import { useArrivalFocus } from '../lib/arrival.js'
import { DECISION_BUTTON_LIMIT, normalizeAskOptions, openAsk, presentAsk, recordedAsk } from '../../../../../../packages/core/src/ask.js'
import { askKey, repliedTo, roomAsk, type RoomAsk } from '../../../shared/task-waits.js'
import type { DelegatedTaskDto } from '../../../shared/types.js'

export function decisionPlacement(slot: ChoiceAsk | undefined, task: DelegatedTaskDto | null | undefined, gate: boolean): { thread: boolean; choice: boolean } {
  const approval = !task?.question && !!task?.approvals.some(one => !one.answer)
  return { thread: !slot || gate || approval, choice: !!slot && !gate }
}

export const openAskAt = (messages: readonly BotMessage[], busy: boolean): number => !busy && openAsk(messages.at(-1)) ? messages.length - 1 : -1

export const cardOptions = (turn: BotMessage | undefined): string[] => turn?.options ? [...turn.options] : []

export const decisionCardEligible = (turn: BotMessage | undefined, ask?: RoomAsk): boolean => turn ? (ask?.choice ?? true) && cardOptions(turn).length > 0 : !!ask && (ask.question || ask.part !== undefined)

export const openChoiceAt = (messages: readonly BotMessage[], busy: boolean): number => {
  const at = openAskAt(messages, busy)
  return decisionCardEligible(messages[at]) ? at : -1
}

export const choiceCard = (question: string, options: readonly string[]): string => question ? `${question}\n${options.join('\0')}` : ''

export const answeredWith = (messages: readonly BotMessage[], at: number): string | undefined => {
  return recordedAsk(messages, at)?.answer?.text
}

export interface ReplySeen { ask?: string | undefined; mark?: string | undefined }

export function seeReply(seen: ReplySeen, task: DelegatedTaskDto | null | undefined, messages: readonly BotMessage[]): { seen: ReplySeen; replied: boolean } {
  const ask = task ? askKey(task) : undefined
  const reply = messages.filter(one => one.role === 'user' && !one.aside).at(-1)
  const mark = reply && (reply.turn ?? reply.at ?? reply.text)
  const now = seen.ask === ask ? seen : { ask, mark }
  return { seen: now, replied: !!task && ask !== undefined && (repliedTo(task, messages) || mark !== now.mark) }
}

export function useReplied(task: DelegatedTaskDto | null | undefined, messages: readonly BotMessage[]): boolean {
  const seen = useRef<ReplySeen>({})
  const now = seeReply(seen.current, task, messages)
  seen.current = now.seen
  return now.replied
}

export interface RoomPin { ask: RoomAsk; slot: ChoiceAsk | undefined; questionShown: string | undefined; failureShown: boolean }

export function roomPin(messages: readonly BotMessage[], busy: boolean, task: DelegatedTaskDto | null | undefined, replied: boolean, gate: boolean, pick: Omit<ChoiceAsk, 'question' | 'options'>): RoomPin {
  const last = messages.at(-1), turn = messages[openAskAt(messages, busy)]
  const ask = roomAsk({ asking: !!turn, task, replied, settled: !busy && last?.role === 'assistant' && !last.streaming ? last.text : undefined, failed: !!last?.error, gate })
  const slot = !decisionCardEligible(turn, ask) ? undefined : ask.choice ? { ...pick, ...presentAsk(turn?.text ?? '', cardOptions(turn)) } : ask.question ? { ...pick, ...presentAsk(task?.question ?? '', []) } : { ...pick, ...presentAsk(ask.part ?? '', []) }
  return { ask, slot, questionShown: ask.questionShown, failureShown: !!last?.error }
}

export function choiceCommand(key: string, count: number, index: number): { pick?: number; move?: number; exit?: true } {
  if (!count) return {}
  if (key === 'Escape') return { exit: true }
  if (/^[1-9]$/.test(key)) { const at = Number(key) - 1; return at < Math.min(count, DECISION_BUTTON_LIMIT) ? { pick: at } : {} }
  if (key === 'ArrowDown' || key === 'ArrowRight') return { move: (index + 1 + count) % count }
  if (key === 'ArrowUp' || key === 'ArrowLeft') return { move: (index - 1 + count) % count }
  if (key === 'Enter' && index >= 0 && index < count) return { pick: index }
  return {}
}

export interface ChoiceAsk { question: string; options: readonly string[]; draft: string; onPick(text: string): void; focusComposer(): void }

export function Choices({ room, entered, question, options, draft, lang, onPick, focusComposer }: Partial<Omit<ChoiceAsk, 'question' | 'options'>> & {
  room: string
  entered: boolean
  question: string
  options: readonly string[]
  lang: ThreadLang
}) {
  const presented = presentAsk(question, options)
  question = presented.question
  options = presented.options
  const buttonsShown = normalizeAskOptions(options)
  const shown = choiceCard(question, options)
  const short = !question.includes('\n') && question.length <= 140
  const listRef = useArrivalFocus<HTMLDivElement>(room, shown, entered, options.length > 0 && !draft?.trim())
  const t = threadT(lang)
  const pick = useRef(onPick)
  const back = useRef(focusComposer)
  pick.current = onPick
  back.current = focusComposer
  const choose = (text: string) => { pick.current?.(text); back.current?.() }
  const onKeyDown = (event: ReactKey<HTMLElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return
    const buttons = [...listRef.current?.querySelectorAll('button') ?? []]
    const command = choiceCommand(event.key, buttons.length, buttons.indexOf(document.activeElement as HTMLButtonElement))
    if (command.exit) { event.preventDefault(); event.stopPropagation(); back.current?.(); return }
    if (command.move !== undefined) { event.preventDefault(); buttons[command.move]?.focus(); return }
    if (command.pick !== undefined) { event.preventDefault(); choose(options[command.pick]!) }
  }
  return <Leaving scope={room}><DecisionCard
    key="ask"
    entered={entered}
    choice
    role="group"
    testId="decision-choice"
    icon={<CircleHelp size={14} />}
    label={t('card.answerNeeded')}
    title={short ? question : undefined}
    sub={options.length ? undefined : t('card.replyBelow')}
    onKeyDown={onKeyDown}
  >
    {!short || options.length > 0 ? <>
      {!short && <div className="bubble-msg-body">{renderMarkdown(question)}</div>}
      {options.length > 0 && <div ref={listRef} className="decision-options">
        {buttonsShown.options.map((option, index) => <button key={`${index}\n${option}`} type="button" className="decision-option" onClick={() => choose(option)}>{option}</button>)}
        {buttonsShown.remaining.length > 0 && <p>{buttonsShown.remaining.join(' · ')}</p>}
      </div>}
    </> : undefined}
  </DecisionCard></Leaving>
}
