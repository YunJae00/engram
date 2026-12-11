export interface Arrival { scope: string; from: number; held: boolean }

export function arrival(prev: Arrival | null, scope: string | undefined, end: number, waiting: boolean): Arrival | null {
  if (scope === undefined) return null
  if (prev?.scope !== scope) return { scope, from: end, held: waiting }
  return prev.held && !(waiting && end === prev.from) ? { ...prev, held: false } : prev
}

export const arrivedAt = (state: Arrival | null, key: number, waiting: boolean): boolean => !!state && key >= state.from && !(waiting && state.held)
