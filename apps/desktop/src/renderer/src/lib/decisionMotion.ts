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

export function watchLeaving(root: HTMLElement): () => void {
  const seen = new MutationObserver(changes => {
    const ms = motionMs('--motion-slow')
    for (const change of changes) for (const gone of change.removedNodes) {
      if (!(gone instanceof HTMLElement) || !leaves(gone)) continue
      leave(gone, copy => change.target.insertBefore(copy as HTMLElement, change.nextSibling?.parentNode === change.target ? change.nextSibling : null), ms)
    }
    if (document.activeElement === document.body) root.closest('.bots-chat')?.querySelector('textarea')?.focus()
  })
  seen.observe(root, { childList: true, subtree: true })
  return () => seen.disconnect()
}
