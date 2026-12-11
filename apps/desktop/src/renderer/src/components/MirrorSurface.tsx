import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentInputDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { FrameScreen } from './FrameScreen.js'
import { HandGhost } from './HandGhost.js'
import { keyIsComposing, useComposingGuard } from '../lib/composing.js'
import { t } from '../i18n.js'
import { motionMs } from '../lib/motion.js'
import { agentMirror } from '../lib/agentMirrorLive.js'

const MODIFIER = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const
const BUTTON: Record<number, 'left' | 'middle' | 'right'> = { 0: 'left', 1: 'middle', 2: 'right' }
const MOVE_EVERY_MS = 16
const PRESSED_KEYS = new Set(['Enter', 'Backspace', 'Delete', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])

function modifiersOf(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? MODIFIER.alt : 0) | (e.ctrlKey ? MODIFIER.ctrl : 0) | (e.metaKey ? MODIFIER.meta : 0) | (e.shiftKey ? MODIFIER.shift : 0)
}

export function MirrorSurface({ live, hasFrame, lane, tab }: { live: boolean; hasFrame: boolean; lane: string; tab: string }) {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef<HTMLCanvasElement>(null)
  const shown = useRef(tab)
  const drawn = useRef('')
  const [left, setLeft] = useState<'held' | 'fading' | null>(null)
  useLayoutEffect(() => {
    if (shown.current === tab) return
    const from = box.current?.querySelector('canvas'), to = last.current, before = shown.current
    shown.current = tab
    if (!from || !to || !before || !tab || drawn.current !== before) return
    to.width = from.width
    to.height = from.height
    to.getContext('2d')?.drawImage(from, 0, 0)
    setLeft('held')
  }, [tab])
  const painted = useCallback((image: string) => {
    drawn.current = agentMirror.pageOf(lane, image) ?? drawn.current
    if (drawn.current === shown.current) setLeft(now => now === 'held' ? 'fading' : now)
  }, [lane])
  useEffect(() => {
    if (left !== 'fading') return
    const timer = setTimeout(() => setLeft(null), motionMs('--motion-slow'))
    return () => clearTimeout(timer)
  }, [left])
  const keys = useRef<HTMLTextAreaElement>(null)
  const lastMove = useRef(0)
  const ime = useComposingGuard()
  const send = (input: AgentInputDto) => void api.agentInput(input, lane).catch(() => {})
  const at = (e: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const canvas = box.current?.querySelector('canvas')
    const rect = canvas?.getBoundingClientRect()
    if (!canvas || !rect || rect.width === 0 || rect.height === 0 || canvas.width === 0 || canvas.height === 0) return null
    const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height)
    const drawnW = canvas.width * scale
    const drawnH = canvas.height * scale
    const left = rect.left + (rect.width - drawnW) / 2
    const top = rect.top + (rect.height - drawnH) / 2
    const x = (e.clientX - left) / drawnW
    const y = (e.clientY - top) / drawnH
    if (x < 0 || x > 1 || y < 0 || y > 1) return null
    return { x, y }
  }
  const mouse = (e: React.MouseEvent, type: 'pressed' | 'released' | 'moved') => {
    const p = at(e)
    if (!p || !live) return
    if (type === 'moved') {
      const now = Date.now()
      if (now - lastMove.current < MOVE_EVERY_MS) return
      lastMove.current = now
    }
    send({ kind: 'mouse', type, ...p, button: type === 'moved' ? 'none' : (BUTTON[e.button] ?? 'left'), clicks: e.detail, modifiers: modifiersOf(e) })
  }
  const key = (e: React.KeyboardEvent<HTMLTextAreaElement>, type: 'down' | 'up') => {
    if (ime.blocks(e)) {
      if (e.key === 'Enter' && !keyIsComposing(e.nativeEvent)) e.preventDefault()
      return
    }
    if (e.key === 'Escape') return
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey
    const typed = type === 'down' && plain && e.key.length === 1 ? e.key : type === 'down' && e.key === 'Enter' ? '\r' : undefined
    if (!typed && !PRESSED_KEYS.has(e.key) && plain && e.key.length !== 1) return
    e.preventDefault()
    if (live) send({ kind: 'key', type, key: e.key, code: e.code, keyCode: e.keyCode, ...(typed ? { text: typed } : {}), modifiers: modifiersOf(e) })
  }
  useEffect(() => {
    const el = box.current
    if (!el) return
    let scheduled = 0
    let pending: Extract<AgentInputDto, { kind: 'mouse' }> | null = null
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const p = at(e)
      if (!p || !live) return
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1
      pending = { kind: 'mouse', type: 'wheel', ...p, deltaX: (pending?.deltaX ?? 0) + e.deltaX * unit, deltaY: (pending?.deltaY ?? 0) + e.deltaY * unit, modifiers: modifiersOf(e) }
      if (!scheduled) scheduled = requestAnimationFrame(() => {
        scheduled = 0
        if (pending) send(pending)
        pending = null
      })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => { el.removeEventListener('wheel', wheel); cancelAnimationFrame(scheduled) }
  }, [live, lane])
  return (
    <div
      ref={box}
      className="mirror-surface"
      onMouseDown={(e) => {
        e.preventDefault()
        keys.current?.focus()
        mouse(e, 'pressed')
      }}
      onMouseUp={(e) => mouse(e, 'released')}
      onMouseMove={(e) => mouse(e, 'moved')}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="mirror-screen" hidden={!hasFrame}>
        <FrameScreen lane={lane} onPaint={painted} />
        <canvas ref={last} className="mirror-last" data-motion={left === 'fading' ? 'tab' : undefined} hidden={left === null} aria-hidden />
        <HandGhost />
      </div>
      <textarea
        ref={keys}
        className="live-keys"
        aria-label={t('live.hint')}
        onKeyDown={(e) => key(e, 'down')}
        onKeyUp={(e) => key(e, 'up')}
        onCompositionStart={ime.onCompositionStart}
        onCompositionEnd={(e) => {
          ime.onCompositionEnd()
          if (e.data && live) send({ kind: 'text', text: e.data })
          e.currentTarget.value = ''
        }}
        onPaste={(e) => {
          e.preventDefault()
          const text = e.clipboardData.getData('text')
          if (text && live) send({ kind: 'text', text })
        }}
        onChange={(e) => {
          if (!(e.nativeEvent as InputEvent).isComposing && e.target.value) {
            if (live) send({ kind: 'text', text: e.target.value })
            e.target.value = ''
          }
        }}
      />
    </div>
  )
}
