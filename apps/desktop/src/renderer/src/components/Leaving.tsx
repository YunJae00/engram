import { Children, createContext, isValidElement, useContext, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { motionMs } from '../lib/motion.js'

export interface Held { key: string; node: ReactElement; leaving: boolean }

export const Leave = createContext<(() => void) | null>(null)

export const useLeave = (): (() => void) | null => useContext(Leave)

export function held(prev: readonly Held[], now: readonly ReactElement[], animate: () => boolean): Held[] {
  const current = new Map(now.map(node => [String(node.key), node]))
  const kept = prev.flatMap(one => current.has(one.key) ? [{ key: one.key, node: current.get(one.key)!, leaving: false }] : animate() ? [{ ...one, leaving: true }] : [])
  return [...kept, ...now.filter(node => !prev.some(one => one.key === String(node.key))).map(node => ({ key: String(node.key), node, leaving: false }))]
}

export function Leaving({ scope, children }: { scope: string | undefined; children?: ReactNode }) {
  const outer = useContext(Leave)
  const state = useRef<{ scope: string | undefined; shown: Held[] }>({ scope, shown: [] })
  const [, redraw] = useState(0)
  const now = Children.toArray(children).filter(isValidElement)
  state.current = { scope, shown: held(state.current.scope === scope ? state.current.shown : [], now, () => state.current.scope === scope && motionMs('--motion-slow') > 0) }
  const gone = (key: string) => { state.current = { ...state.current, shown: state.current.shown.filter(one => one.key !== key || !one.leaving) }; redraw(n => n + 1) }
  return <>{state.current.shown.map(one => <Leave.Provider key={one.key} value={one.leaving ? () => gone(one.key) : outer}>{one.node}</Leave.Provider>)}</>
}
