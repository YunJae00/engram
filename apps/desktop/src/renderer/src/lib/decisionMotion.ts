import { motionMs } from './motion.js'

export interface LeavingNode {
  cloneNode(deep: boolean): unknown
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  getAttribute(name: string): string | null
  querySelectorAll(selector: string): Iterable<{ removeAttribute(name: string): void }>
  remove(): void
  addEventListener(type: 'animationend', done: () => void, options: { once: true }): void
}
interface Placed { isConnected: boolean; offsetTop: number; offsetLeft: number; offsetWidth: number; previousElementSibling: unknown; nextElementSibling: unknown }

const CARD = '.decision-card'

export const leaves = (node: LeavingNode): boolean =>
  node.getAttribute('data-motion') !== 'exit' && (/(^|\s)decision-card(\s|$)/.test(node.getAttribute('class') ?? '') || [...node.querySelectorAll(CARD)].length > 0)

export function leave(card: LeavingNode, place: (copy: LeavingNode) => void, ms: number): LeavingNode | undefined {
  if (!ms) return undefined
  const copy = card.cloneNode(true) as LeavingNode
  for (const one of [copy, ...copy.querySelectorAll('[data-testid], [id]')]) { one.removeAttribute('data-testid'); one.removeAttribute('id') }
  copy.setAttribute('inert', '')
  copy.setAttribute('aria-hidden', 'true')
  copy.setAttribute('data-motion', 'exit')
  place(copy)
  let over = false
  const done = (): void => { if (!over) { over = true; copy.remove() } }
  copy.addEventListener('animationend', done, { once: true })
  setTimeout(done, ms)
  return copy
}

export function settle(holding: Set<LeavingNode>, added: readonly LeavingNode[]): void {
  for (const copy of holding as Set<LeavingNode & Placed>) {
    const taker = (added as readonly (LeavingNode & Placed)[]).find(card => leaves(card) && (card.previousElementSibling === copy || card.nextElementSibling === copy))
    if (taker && copy.isConnected) {
      copy.setAttribute('style', `top:${Math.min(copy.offsetTop, taker.offsetTop)}px;left:${taker.offsetLeft}px;width:${taker.offsetWidth}px`)
      copy.setAttribute('data-slot', 'overlay')
    }
    if (taker || !copy.isConnected) holding.delete(copy)
  }
}

export function watchLeaving(root: HTMLElement): () => void {
  const holding = new Set<LeavingNode>()
  const seen = new MutationObserver(changes => {
    const ms = motionMs('--motion-slow')
    for (const change of changes) for (const gone of change.removedNodes) {
      if (!(gone instanceof HTMLElement) || !leaves(gone)) continue
      const copy = leave(gone, placed => change.target.insertBefore(placed as HTMLElement, change.nextSibling?.parentNode === change.target ? change.nextSibling : null), ms)
      if (copy) holding.add(copy)
    }
    settle(holding, changes.flatMap(change => [...change.addedNodes]).filter(node => node instanceof HTMLElement))
    if (document.activeElement === document.body) root.closest('.bots-chat')?.querySelector('textarea')?.focus()
  })
  seen.observe(root, { childList: true, subtree: true })
  return () => seen.disconnect()
}
