import { afterEach, expect, it, vi } from 'vitest'
import { aimSent, scrollSent } from '../src/renderer/src/lib/sentTurn.js'

const store = (): Storage => {
  const kept = new Map<string, string>()
  return { getItem: key => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, value) }, removeItem: key => { kept.delete(key) }, clear: () => kept.clear(), key: () => null, get length() { return kept.size } }
}

const thread = (turns: string[]) => {
  const scrolled: string[] = [], aimed: string[] = []
  const nodes = turns.map(turn => ({ getAttribute: (name: string) => name === 'data-turn' ? turn : null, scrollIntoView: () => { scrolled.push(turn) }, setAttribute: (name: string, value: string) => { aimed.push(`${turn}:${name}=${value}`) }, ownerDocument: null }))
  return { root: { querySelectorAll: () => nodes } as unknown as ParentNode, scrolled, aimed }
}

afterEach(() => { vi.unstubAllGlobals() })

it('a marker clicked in one window brings an already open window of the receiving room to the brief once', () => {
  vi.stubGlobal('localStorage', store())
  vi.stubGlobal('sessionStorage', store())
  aimSent('garden', 'brief:job-7:p2')
  vi.stubGlobal('sessionStorage', store())
  const other = thread(['brief:job-7:p1']), receiver = thread(['brief:job-7:p1', 'brief:job-7:p2'])
  scrollSent('pantry', receiver.root)
  scrollSent('garden', other.root)
  expect(receiver.scrolled).toEqual([])
  scrollSent('garden', receiver.root)
  scrollSent('garden', receiver.root)
  expect(receiver.scrolled).toEqual(['brief:job-7:p2'])
  expect(receiver.aimed).toEqual(['brief:job-7:p2:data-motion=aimed'])
  expect(other.aimed).toEqual([])
})
