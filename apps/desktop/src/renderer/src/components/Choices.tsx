import { CircleHelp } from 'lucide-react'
import type { RoomDecision } from '../../../shared/task-waits.js'
import { useEntered } from '../lib/arrival.js'
import { threadT, type ThreadLang } from '../lib/threadLang.js'
import { DecisionCard } from './DecisionCard.js'

export function ChoiceCard({ decision, lang, entered, onPick }: { decision: RoomDecision | undefined; lang: ThreadLang; entered: boolean; onPick(text: string): void }) {
  if (!decision?.choice) return null
  const tt = threadT(lang)
  return <div className="decision-stack decision-choice" data-testid="choices" data-decision={decision.choice} onKeyDown={event => {
    const option = event.metaKey || event.ctrlKey || event.altKey ? undefined : decision.options[Number(event.key) - 1]
    if (option === undefined) return
    event.preventDefault()
    onPick(option)
  }}>
    <DecisionCard key={decision.choice} entered={entered} icon={<CircleHelp size={14} />} label={tt('card.answerNeeded')} title={undefined} sub={tt('card.pickOrType')}>
      {decision.options.map((option, index) => <button key={option} type="button" className="secondary decision-option" data-key={String(index + 1)} autoFocus={index === 0} onClick={() => onPick(option)}><kbd aria-hidden>{index + 1}</kbd>{option}</button>)}
    </DecisionCard>
  </div>
}

export function Choices({ decision, scope, lang, onPick }: { decision: RoomDecision | undefined; scope: string | undefined; lang: ThreadLang; onPick(text: string): void }) {
  const entered = useEntered(scope, decision?.choice ? [decision.choice] : [])
  return <ChoiceCard decision={decision} lang={lang} entered={!!decision?.choice && entered.includes(decision.choice)} onPick={onPick} />
}

export function PastChoices({ options }: { options: readonly string[] }) {
  if (!options.length) return null
  return <div className="reply-chips" data-testid="past-choices">{options.map(option => <span key={option} className="reply-chip">{option}</span>)}</div>
}
