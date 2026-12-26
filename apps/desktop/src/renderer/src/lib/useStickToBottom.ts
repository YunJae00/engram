import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { motionCurve, motionEase, motionMs } from './motion.js'

type Message = { role: string; streaming?: boolean }
const AT_FOOT = 48
const LEAVE = 8

export function useStickToBottom(ref: RefObject<HTMLElement | null>, messages: Message[], thread?: string | null): { away: boolean; toFoot(): void } {
  const [away, setAway] = useState(false)
  const state = useRef<{ list: HTMLElement; thread?: string | null; users: number; follow(fresh?: boolean, sent?: boolean): void; disconnect(): void }>()
  useLayoutEffect(() => {
    const list = ref.current
    const users = messages.filter(message => message.role === 'user').length
    if (state.current?.list !== list || state.current?.thread !== thread) {
      state.current?.disconnect()
      state.current = undefined
      setAway(false)
      if (!list) return
      let pinned = true
      let shownAway = false
      let frame = 0
      let poked = 0
      let applied = list.scrollTop
      let started = 0
      let from = 0
      let span = 0
      let ease = (progress: number) => progress
      let height = list.clientHeight
      const bottom = () => Math.max(0, list.scrollHeight - list.clientHeight)
      const gap = () => bottom() - list.scrollTop
      let anchor: Element | undefined
      let anchorAt = 0
      let moving = false
      const offset = (element: Element) => element.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop
      const capture = () => {
        const edge = list.getBoundingClientRect().top
        anchor = [...list.children].find(child => child.getBoundingClientRect().bottom > edge)
        anchorAt = anchor ? offset(anchor) : 0
      }
      const keep = () => {
        if (pinned || moving) return
        const moved = anchor?.isConnected ? offset(anchor) - anchorAt : 0
        if (Math.abs(moved) >= 1) {
          const before = list.scrollTop
          list.scrollTop = before + moved
          applied += list.scrollTop - before
        }
        capture()
      }
      let passed: Element | null = null
      const reply = (): Element | null => {
        const rows = list.querySelectorAll('.bubble-turn.mine, .bubble-msg.assistant')
        const last = rows[rows.length - 1]
        return last && last !== passed && last.matches('.bubble-msg.assistant') ? last : null
      }
      passed = reply()
      const cardTop = (): number => {
        const card = reply()
        return card ? Math.max(0, offset(card)) : Infinity
      }
      const target = () => Math.min(bottom(), cardTop())
      const mark = (next: boolean) => { if (next === shownAway) return; shownAway = next; setAway(next) }
      const release = () => {
        pinned = false
        if (frame) { cancelAnimationFrame(frame); frame = 0 }
        capture()
        mark(gap() > AT_FOOT)
      }
      const pin = () => { pinned = true; passed = reply() ?? passed; mark(false) }
      const tick = (now: number) => {
        frame = 0
        if (!pinned) return
        const progress = span ? Math.max(0, Math.min(1, (now - started) / span)) : 1
        const end = target()
        list.scrollTop = from + (end - from) * ease(progress)
        applied = list.scrollTop
        if (progress < 1) frame = requestAnimationFrame(tick)
        else settle()
      }
      const settle = () => { if (bottom() - target() >= 1) { passed = reply(); release() } }
      const scroll = () => {
        const next = list.scrollTop
        if (Math.abs(next - applied) < 1) return
        moving = true
        const upward = next < applied
        const distance = bottom() - next
        if (distance <= LEAVE) pin()
        else if (upward || distance > AT_FOOT) release()
        else pin()
        applied = next
      }
      const follow = (fresh = false, sent = false) => {
        keep()
        scroll()
        if (fresh) pin()
        const freed = list.clientHeight - height
        height = list.clientHeight
        if (!pinned) { mark(gap() > AT_FOOT); return }
        if (sent) {
          if (frame) { cancelAnimationFrame(frame); frame = 0 }
          list.scrollTop = target()
          applied = list.scrollTop
          const sink = motionMs('--motion-slow')
          const room = Math.min(freed, list.scrollTop)
          if (room > 0 && sink) list.animate([{ transform: `translateY(${-room}px)` }, { transform: 'none' }], { duration: sink, easing: motionCurve('--ease') })
          settle()
          return
        }
        if (frame) return
        from = list.scrollTop
        applied = from
        if (Math.abs(target() - from) < 1) { settle(); return }
        span = motionMs('--motion-slow')
        ease = motionEase('--ease')
        started = performance.now()
        frame = requestAnimationFrame(tick)
      }
      const poke = () => {
        keep()
        if (poked) return
        poked = requestAnimationFrame(() => { poked = 0; follow() })
      }
      const rested = () => { moving = false; keep() }
      const nudge = () => { if (gap() > LEAVE || frame) release() }
      const wheel = (event: WheelEvent) => { if (event.deltaY < 0) nudge() }
      const key = (event: KeyboardEvent) => { if (event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Home') nudge() }
      const touch = () => nudge()
      list.addEventListener('scroll', scroll, { passive: true })
      list.addEventListener('scrollend', rested)
      list.addEventListener('wheel', wheel, { passive: true })
      list.addEventListener('touchstart', touch, { passive: true })
      list.addEventListener('keydown', key)
      const resized = new ResizeObserver(() => poke())
      const watchChildren = () => {
        resized.disconnect()
        resized.observe(list)
        for (const child of list.children) resized.observe(child)
      }
      const changed = new MutationObserver(records => {
        if (records.some(record => record.type === 'childList' && record.target === list)) watchChildren()
        poke()
      })
      changed.observe(list, { childList: true, subtree: true })
      watchChildren()
      list.scrollTop = bottom()
      applied = list.scrollTop
      state.current = { list, thread, users, follow, disconnect: () => {
        cancelAnimationFrame(frame)
        cancelAnimationFrame(poked)
        resized.disconnect(); changed.disconnect()
        list.removeEventListener('scroll', scroll)
        list.removeEventListener('scrollend', rested)
        list.removeEventListener('wheel', wheel)
        list.removeEventListener('touchstart', touch)
        list.removeEventListener('keydown', key)
      } }
    }
    const current = state.current
    if (!current) return
    const fresh = users > current.users
    current.users = users
    current.follow(fresh, fresh)
  })
  useEffect(() => () => { state.current?.disconnect(); state.current = undefined }, [])
  return { away, toFoot: useCallback(() => state.current?.follow(true), []) }
}
