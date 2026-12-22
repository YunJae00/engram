import { useState } from 'react'

export interface PaneSpan { least: number; start: number; most: number }
export type PaneSide = 'left' | 'right'

const KEY_STEP = 16

export const within = (width: number, span: PaneSpan): number => Math.round(Math.max(span.least, Math.min(span.most, width)))

export const draggedWidth = (width: number, moved: number, side: PaneSide, span: PaneSpan): number => within(width + (side === 'left' ? moved : -moved), span)

export function keyedWidth(key: string, width: number, side: PaneSide, span: PaneSpan): number | null {
  if (key === 'ArrowLeft' || key === 'ArrowRight') return draggedWidth(width, key === 'ArrowRight' ? KEY_STEP : -KEY_STEP, side, span)
  return key === 'Home' ? within(span.least, span) : key === 'End' ? within(span.most, span) : null
}

export function usePaneWidth(key: string, span: PaneSpan): [number, (width: number) => void] {
  const [width, setWidth] = useState(() => within(Number(localStorage.getItem(key)) || span.start, span))
  return [width, next => { setWidth(next); localStorage.setItem(key, String(next)) }]
}
