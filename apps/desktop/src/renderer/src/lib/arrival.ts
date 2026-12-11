import { useRef } from 'react'

export interface Arrival { scope: string; from: number; held: readonly number[]; landed: readonly number[] }

export function arrival(prev: Arrival | null, scope: string | undefined, end: number, waiting: readonly number[]): Arrival | null {
  if (scope === undefined) return null
  if (prev?.scope !== scope) return { scope, from: end, held: waiting, landed: [] }
  const freed = prev.held.filter(key => !waiting.includes(key))
  return freed.length ? { ...prev, held: prev.held.filter(key => waiting.includes(key)), landed: [...prev.landed, ...freed] } : prev
}

export const arrivedAt = (state: Arrival | null, key: number): boolean => !!state && (state.landed.includes(key) || (key >= state.from && !state.held.includes(key)))

export const added = (prev: Arrival | null, scope: string | undefined, bare: readonly number[]): Arrival | null => arrival(prev, scope, Infinity, bare)

export interface Entry { scope: string; known: readonly string[]; entered: readonly string[] }

export function entry(prev: Entry | null, scope: string | undefined, keys: readonly string[]): Entry | null {
  if (scope === undefined) return null
  if (prev?.scope !== scope) return { scope, known: keys, entered: [] }
  return { scope, known: keys, entered: keys.filter(key => prev.entered.includes(key) || !prev.known.includes(key)) }
}

export function useEntered(scope: string | undefined, keys: readonly string[]): readonly string[] {
  const state = useRef<Entry | null>(null)
  state.current = entry(state.current, scope, keys)
  return state.current?.entered ?? []
}
