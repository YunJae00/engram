import type { DeskResult } from './desk-loop.js'

export interface DeskEnd { kind: 'waiting' | 'blocked'; text: string }

const ended = new Map<string, DeskEnd>()
const quits = new Map<string, AbortController>()
const heard = new Set<() => void>()

export function deskEnd(result: Pick<DeskResult, 'status' | 'question'>): DeskEnd | undefined {
  if (!result.question) return undefined
  if (result.status === 'needs_person') return { kind: 'waiting', text: result.question }
  return result.status === 'blocked' ? { kind: 'blocked', text: result.question } : undefined
}

export const deskEnds = (): ReadonlyMap<string, DeskEnd> => ended

export function onDeskEnds(listener: () => void): () => void {
  heard.add(listener)
  return () => { heard.delete(listener) }
}

const changed = (): void => { for (const listener of heard) listener() }

export function clearDeskEnd(lane: string): void {
  quits.get(lane)?.abort()
  quits.delete(lane)
  if (ended.delete(lane)) changed()
}

export function deskRunEnded(lane: string, result: Pick<DeskResult, 'status' | 'question'>, said: (signal: AbortSignal) => Promise<void>): void {
  clearDeskEnd(lane)
  const end = deskEnd(result)
  if (!end) return
  const quit = new AbortController()
  quits.set(lane, quit)
  ended.set(lane, end)
  void said(quit.signal).then(() => { if (!quit.signal.aborted) clearDeskEnd(lane) })
  changed()
}
