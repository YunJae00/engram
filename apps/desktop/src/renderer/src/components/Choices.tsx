import { CircleHelp } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent as ReactKey } from 'react'
import type { BotMessage } from '../lib/botThreads.js'
import { useEntered } from '../lib/arrival.js'
import { motionMs } from '../lib/motion.js'
import { threadT, type ThreadLang } from '../lib/threadLang.js'
import { DecisionCard } from './DecisionCard.js'

export const openChoices = (messages: readonly BotMessage[], busy: boolean): string[] => {
  const last = messages.at(-1)
  return !busy && last?.role === 'assistant' && !last.streaming && !last.error ? last.options ?? [] : []
}

export function choiceCommand(key: string, count: number, index: number): { pick?: number; move?: number; exit?: true } {
  if (!count) return {}
  if (key === 'Escape') return { exit: true }
  if (/^[1-4]$/.test(key)) { const at = Number(key) - 1; return at < count ? { pick: at } : {} }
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
  const asked = useRef(question)
  const heldRef = useRef<readonly string[]>([])
  const armed = useRef(false)
  const seen = useRef<string | null>(null)
  const roomSeen = useRef<string | null>(null)
  const [held, setHeld] = useState<readonly string[]>([])
  const [phase, setPhase] = useState<'show' | 'leave'>('show')
  const signature = options.join('\0')
  if (options.length) asked.current = question
  const visible = options.length ? options : phase === 'leave' ? held : []
  const title = options.length ? question : asked.current
  const entered = useEntered(loaded ? room : undefined, visible.length ? [`${title}\n${visible.join('\n')}`] : []).includes(`${title}\n${visible.join('\n')}`)
  const t = threadT(lang)
  const pick = useRef(onPick)
  const back = useRef(focusComposer)
  const optionsRef = useRef(options)
  pick.current = onPick
  back.current = focusComposer
  optionsRef.current = options
  const choose = (text: string) => { pick.current(text); back.current() }
  useEffect(() => {
    if (roomSeen.current !== room) { roomSeen.current = room; armed.current = false; seen.current = null; heldRef.current = []; setHeld([]); setPhase('show') }
    if (!loaded) return
    if (!armed.current) { armed.current = true; seen.current = signature; return }
    if (seen.current === signature) return
    const opened = !seen.current && !!signature
    seen.current = signature
    if (opened && !draft.trim()) listRef.current?.querySelector('button')?.focus()
  }, [room, loaded, signature, draft])
  useEffect(() => {
    const current = optionsRef.current
    if (current.length) { heldRef.current = current; setHeld(current); setPhase('show'); return }
    if (!heldRef.current.length) return
    if (motionMs('--motion-slow') === 0) { heldRef.current = []; setHeld([]); setPhase('show'); return }
    setPhase('leave')
  }, [signature])
  const onKeyDown = (event: ReactKey<HTMLElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return
    const buttons = [...listRef.current?.querySelectorAll('button') ?? []]
    const command = choiceCommand(event.key, visible.length, buttons.indexOf(document.activeElement as HTMLButtonElement))
    if (command.exit) { event.preventDefault(); event.stopPropagation(); focusComposer(); return }
    if (command.move !== undefined) { event.preventDefault(); buttons[command.move]?.focus(); return }
    if (command.pick !== undefined) { event.preventDefault(); choose(visible[command.pick]!) }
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
  if (!visible.length) return null
  return <DecisionCard
    entered={entered}
    leaving={phase === 'leave'}
    choice
    role="group"
    testId="decision-choice"
    icon={<CircleHelp size={14} />}
    label={t('card.answerNeeded')}
    title={title}
    onKeyDown={onKeyDown}
    onMotionEnd={() => { if (phase === 'leave') { heldRef.current = []; setHeld([]); setPhase('show') } }}
  >
    <div ref={listRef} className="decision-options">
      {visible.map((option, index) => <button key={`${index}\n${option}`} type="button" className="decision-option" disabled={phase === 'leave'} onClick={() => choose(option)}>{option}</button>)}
    </div>
  </DecisionCard>
}
