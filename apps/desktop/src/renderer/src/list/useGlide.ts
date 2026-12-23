import { useLayoutEffect, useRef, type RefObject } from 'react'
import { motionCurve, motionMs } from '../lib/motion.js'
import type { Moving } from './rowMotion.js'

const BLOCKS = '.list-section-head, .list-row, .list-empty'

interface Block { offsetTop: number; dataset: { motion?: string | undefined }; style: { top: string }; animate(frames: { transform: string }[], options: KeyframeAnimationOptions): unknown }

export function glide<T extends Block>(blocks: readonly T[], before: ReadonlyMap<T, number>, ms: number, easing: string): void {
  for (const one of blocks) if (one.dataset.motion === 'leave' && before.has(one)) one.style.top = `${before.get(one)}px`
  if (!ms) return
  for (const [one, by] of blocks.map(one => [one, (before.get(one) ?? one.offsetTop) - one.offsetTop] as const))
    if (by) one.animate([{ transform: `translateY(${by}px)` }, { transform: 'translateY(0)' }], { duration: ms, easing, composite: 'add' })
}

export function useGlide(panel: RefObject<HTMLElement>, scope: string, rows: readonly Moving<{ room: string }>[]): void {
  const last = useRef<{ scope: string; tops: Map<HTMLElement, number> }>()
  const drawn = rows.map(one => `${one.item.room} ${one.motion ?? ''}`).join('\n')
  useLayoutEffect(() => {
    const blocks = [...panel.current!.querySelectorAll<HTMLElement>(BLOCKS)]
    if (last.current?.scope === scope && rows.some(one => one.motion)) glide(blocks, last.current.tops, motionMs('--motion-enter'), motionCurve('--ease'))
    last.current = { scope, tops: new Map(blocks.map(one => [one, one.offsetTop])) }
  }, [scope, drawn])
}
