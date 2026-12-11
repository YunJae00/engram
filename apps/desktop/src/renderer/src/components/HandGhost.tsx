import { useEffect, useState, type CSSProperties } from 'react'
import { api } from '../api.js'

const LINGER_MS = 2_500

export function HandGhost() {
  const [hand, setHand] = useState<{ x: number; y: number; kind: 'move' | 'press'; at: number } | null>(null)
  const [gone, setGone] = useState(true)
  useEffect(
    () =>
      api.onEvent((event) => {
        if (event.type !== 'agent:pointer') return
        setHand({ x: event.x, y: event.y, kind: event.kind, at: Date.now() })
        setGone(false)
      }),
    [],
  )
  useEffect(() => {
    if (!hand) return
    const fade = setTimeout(() => setGone(true), LINGER_MS)
    return () => clearTimeout(fade)
  }, [hand])
  if (!hand) return null
  return (
    <div
      className={`hand-ghost${hand.kind === 'press' ? ' press' : ''}${gone ? ' gone' : ''}`}
      style={{ '--hand-x': String(hand.x), '--hand-y': String(hand.y) } as CSSProperties}
      data-testid="hand-ghost"
      aria-hidden
    >
      <span className="hand-ghost-ring" key={hand.at} />
      <svg width="18" height="20" viewBox="0 0 18 20">
        <path d="M2 1.5 L2 15 L5.6 11.8 L8.2 17.6 L10.9 16.4 L8.3 10.7 L13.2 10.5 Z" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    </div>
  )
}
