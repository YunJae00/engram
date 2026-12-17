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
interface Placed { isConnected: boolean; append(copy: unknown): void; previousElementSibling: unknown; nextElementSibling: unknown }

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
      copy.setAttribute('data-slot', 'overlay')
      taker.append(copy)
    }
    if (taker || !copy.isConnected) holding.delete(copy)
  }
}

const covered = new WeakSet<object>()

export function removeInPlace(parent: Pick<Node, 'removeChild' | 'insertBefore'>, holding: Set<LeavingNode>, ms: () => number): void {
  if (covered.has(parent)) return
  covered.add(parent)
  const remove = parent.removeChild.bind(parent)
  parent.removeChild = <T extends Node>(child: T): T => {
    const node = child as unknown as LeavingNode
    if (child.nodeType === 1 && leaves(node)) {
      const copy = leave(node, placed => parent.insertBefore(placed as unknown as Node, child.nextSibling), ms())
      if (copy) holding.add(copy)
    }
    return remove(child)
  }
}

const holdings = new WeakMap<HTMLElement, Set<LeavingNode>>()

export function watchLeaving(root: HTMLElement): () => void {
  const holding = holdings.get(root) ?? new Set<LeavingNode>()
  holdings.set(root, holding)
  const ms = () => motionMs('--motion-slow')
  const cover = () => {
    removeInPlace(root, holding, ms)
    for (const card of root.querySelectorAll(CARD)) for (let at = card.parentElement; at && at !== root; at = at.parentElement) removeInPlace(at, holding, ms)
  }
  cover()
  const seen = new MutationObserver(changes => {
    cover()
    settle(holding, changes.flatMap(change => [...change.addedNodes]).filter(node => node instanceof HTMLElement))
    if (document.activeElement === document.body) root.closest('.bots-chat')?.querySelector('textarea')?.focus()
  })
  seen.observe(root, { childList: true, subtree: true })
  return () => seen.disconnect()
}
