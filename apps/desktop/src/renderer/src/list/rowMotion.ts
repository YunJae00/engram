import { useCallback, useRef, useState } from 'react'

export type Motion = 'enter' | 'leave'
export interface Moving<T> { item: T; motion?: Motion }
export interface RowMotion<T> { scope: string; rows: Moving<T>[] }

export function nextRows<T extends { room: string }>(prev: RowMotion<T> | null, scope: string, items: readonly T[]): RowMotion<T> {
  if (prev?.scope !== scope) return { scope, rows: items.map(item => ({ item })) }
  const before = new Map(prev.rows.map(one => [one.item.room, one]))
  const rows = items.map((item): Moving<T> => { const was = before.get(item.room); return !was || was.motion ? { item, motion: 'enter' } : { item } })
  const now = new Set(items.map(item => item.room))
  let at = 0
  for (const one of prev.rows) {
    if (now.has(one.item.room)) at = rows.findIndex(row => row.item.room === one.item.room) + 1
    else rows.splice(at++, 0, { item: one.item, motion: 'leave' })
  }
  return { scope, rows }
}

export function drawnOrder<S>(live: readonly S[], drawn: readonly S[], key: (one: S) => unknown): S[] {
  const out = [...live]
  let at = out.length
  for (const one of [...drawn].reverse()) {
    const found = out.findIndex(other => key(other) === key(one))
    if (found >= 0) at = found
    else out.splice(at, 0, one)
  }
  return out
}

export function sectionLeaving(rows: readonly { motion?: Motion }[]): boolean {
  return rows.length > 0 && rows.every(one => one.motion === 'leave')
}

export function settled<T extends { room: string }>(state: RowMotion<T>, room: string): RowMotion<T> {
  return { scope: state.scope, rows: state.rows.flatMap(one => one.item.room !== room ? [one] : one.motion === 'leave' ? [] : [{ item: one.item }]) }
}

export function useRowMotion<T extends { room: string }>(scope: string, items: readonly T[]): { rows: Moving<T>[]; settle(room: string): void } {
  const state = useRef<RowMotion<T> | null>(null)
  const [, redraw] = useState(0)
  state.current = nextRows(state.current, scope, items)
  const settle = useCallback((room: string) => {
    if (!state.current) return
    state.current = settled(state.current, room)
    redraw(count => count + 1)
  }, [])
  return { rows: state.current.rows, settle }
}
