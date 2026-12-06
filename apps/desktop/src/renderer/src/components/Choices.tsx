import type { BotMessage } from '../lib/botThreads.js'

export const openChoices = (messages: readonly BotMessage[], busy: boolean): string[] => {
  const last = messages.at(-1)
  return !busy && last?.role === 'assistant' && !last.streaming && !last.error ? last.options ?? [] : []
}

export function Choices({ options, onPick }: { options: readonly string[]; onPick(text: string): void }) {
  if (!options.length) return null
  return <div className="reply-chips" data-testid="choices">
    {options.map(option => <button key={option} type="button" className="reply-chip" onClick={() => onPick(option)}>{option}</button>)}
  </div>
}
