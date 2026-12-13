export const CLOSING_TRIES = 3

export type ClosingEntry =
  | { state: 'pending'; attempts: 0 }
  | { state: 'retrying' | 'deferred'; attempts: number }
  | { state: 'delivered' | 'given-up'; attempts: number }

export type ClosingMove = 'start' | 'attempt' | 'defer' | 'deliver' | 'give-up'

export function nextClosing(entry: ClosingEntry | undefined, move: ClosingMove): ClosingEntry {
  if (move === 'start' && !entry) return { state: 'pending', attempts: 0 }
  if (!entry) throw new Error('Closing has not started.')
  if (move === 'attempt' && (entry.state === 'pending' || entry.state === 'deferred') && entry.attempts < CLOSING_TRIES) return { state: 'retrying', attempts: entry.attempts + 1 }
  if (move === 'defer' && entry.state === 'retrying' && entry.attempts < CLOSING_TRIES) return { state: 'deferred', attempts: entry.attempts }
  if (move === 'deliver' && entry.state === 'retrying') return { state: 'delivered', attempts: entry.attempts }
  if (move === 'give-up' && (entry.state === 'retrying' || entry.state === 'pending' || entry.state === 'deferred')) return { state: 'given-up', attempts: entry.attempts }
  throw new Error(`Invalid closing transition: ${entry.state} → ${move}`)
}
