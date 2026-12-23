import { useCallback, useRef, type RefObject } from 'react'
import { leave, type LeavingNode } from './decisionMotion.js'
import { motionMs } from './motion.js'

export function sameView(from: Element, to: Element): void {
  const copies = to.querySelectorAll('*')
  from.querySelectorAll('*').forEach((one, at) => {
    const copy = copies[at]!
    if (one.scrollTop) copy.scrollTop = one.scrollTop
    if (one.scrollLeft) copy.scrollLeft = one.scrollLeft
    if (one instanceof HTMLCanvasElement && one.width && one.height) (copy as HTMLCanvasElement).getContext('2d')?.drawImage(one, 0, 0)
  })
}

export function useLeaving<T extends HTMLElement>(length: Parameters<typeof motionMs>[0]): [RefObject<T>, (node: T | null) => void] {
  const live = useRef<T | null>(null)
  const attach = useCallback((node: T | null) => {
    const gone = node ? null : live.current
    live.current = node
    for (const old of node?.parentElement?.querySelectorAll(':scope > [data-motion="exit"][aria-hidden]') ?? []) if (old.className === node!.className) old.remove()
    if (gone) leave(gone as unknown as LeavingNode, copy => { const placed = copy as unknown as T; gone.after(placed); sameView(gone, placed) }, motionMs(length))
  }, [length])
  return [live, attach]
}
