import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { watchLeaving } from '../lib/decisionMotion.js'

export function DecisionMotion({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => watchLeaving(box.current!), [])
  return <div ref={box} className="decision-motion">{children}</div>
}
