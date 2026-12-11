import { CircleHelp } from 'lucide-react'
import { useEffect, useRef, type KeyboardEvent as ReactKey } from 'react'
import type { BotMessage } from '../lib/botThreads.js'
import { useEntered } from '../lib/arrival.js'
import { threadT, type ThreadLang } from '../lib/threadLang.js'
import { DecisionCard } from './DecisionCard.js'
import { Leaving } from './Leaving.js'

export const openChoices = (messages: readonly BotMessage[], busy: boolean): string[] => {
  const last = messages.at(-1)
  return !busy && last?.role === 'assistant' && !last.streaming && !last.error ? last.options ?? [] : []
}

export const answeredWith = (messages: readonly BotMessage[], at: number): string | undefined => {
  const reply = messages.slice(at + 1).find(later => !later.aside)
  return messages[at]?.options?.length && reply?.role === 'user' ? reply.text : undefined
}

export function choiceCommand(key: string, count: number, index: number): { pick?: number; move?: number; exit?: true } {
  if (!count) return {}
  if (key === 'Escape') return { exit: true }
  if (/^[1-9]$/.test(key)) { const at = Number(key) - 1; return at < count ? { pick: at } : {} }
  if (key === 'ArrowDown' || key === 'ArrowRight') return { move: (index + 1 + count) % count }
  if (key === 'ArrowUp' || key === 'ArrowLeft') return { move: (index - 1 + count) % count }
  if (key === 'Enter' && index >= 0 && index < count) return { pick: index }
  return {}
}

export function chosenText(options: readonly string[], key: string, index: number): string | undefined {
  const command = choiceCommand(key, options.length, index)
  return command.pick === undefined ? undefined : options[command.pick]
}

export function Choices({ room, question, options, loaded, draft, lang, onPick, focusComposer }: {
  room: string
  question: string
  options: readonly string[]
  loaded: boolean
  draft: string
  lang: ThreadLang
  onPick(text: string): void
  focusComposer(): void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const armed = useRef(false)
  const seen = useRef<string | null>(null)
  const roomSeen = useRef<string | null>(null)
  const signature = options.join('\0')
  const entered = useEntered(loaded ? room : undefined, options.length ? [`${question}\n${signature}`] : []).includes(`${question}\n${signature}`)
  const t = threadT(lang)
  const pick = useRef(onPick)
  const back = useRef(focusComposer)
  const optionsRef = useRef(options)
  pick.current = onPick
  back.current = focusComposer
  optionsRef.current = options
  const choose = (text: string) => { pick.current(text); back.current() }
  useEffect(() => {
    if (roomSeen.current !== room) { roomSeen.current = room; armed.current = false; seen.current = null }
    if (!loaded) return
    if (!armed.current) { armed.current = true; seen.current = signature; return }
    if (seen.current === signature) return
    const opened = !seen.current && !!signature
    seen.current = signature
    if (opened && !draft.trim()) listRef.current?.querySelector('button')?.focus()
  }, [room, loaded, signature, draft])
  const onKeyDown = (event: ReactKey<HTMLElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return
    const buttons = [...listRef.current?.querySelectorAll('button') ?? []]
    const command = choiceCommand(event.key, options.length, buttons.indexOf(document.activeElement as HTMLButtonElement))
    if (command.exit) { event.preventDefault(); event.stopPropagation(); focusComposer(); return }
    if (command.move !== undefined) { event.preventDefault(); buttons[command.move]?.focus(); return }
    if (command.pick !== undefined) { event.preventDefault(); choose(options[command.pick]!) }
  }
  useEffect(() => {
    if (!options.length) return
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
      if (listRef.current?.contains(event.target as Node)) return
      if (!(event.target instanceof HTMLTextAreaElement) || event.target.value.trim()) return
      const text = chosenText(optionsRef.current, event.key, -1)
      if (text === undefined) return
      event.preventDefault()
      choose(text)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [signature])
  return <Leaving scope={room}>{options.length > 0 && <DecisionCard
    key={`${question}\n${signature}`}
    entered={entered}
    choice
    role="group"
    testId="decision-choice"
    icon={<CircleHelp size={14} />}
    label={t('card.answerNeeded')}
    title={question}
    onKeyDown={onKeyDown}
  >
    <div ref={listRef} className="decision-options">
      {options.map((option, index) => <button key={`${index}\n${option}`} type="button" className="decision-option" onClick={() => choose(option)}>{option}</button>)}
    </div>
  </DecisionCard>}</Leaving>
}
