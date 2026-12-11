import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { motionEase, motionMs } from './motion.js'

type Message = { role: string; streaming?: boolean }
const AT_FOOT = 48

export function useStickToBottom(ref: RefObject<HTMLElement | null>, messages: Message[], thread?: string | null): { away: boolean; toFoot(): void } {
  const [away, setAway] = useState(false)
  const state = useRef<{ list: HTMLElement; thread?: string | null; users: number; follow(fresh?: boolean): void; disconnect(): void }>()
  useLayoutEffect(() => {
    const list = ref.current
    const users = messages.filter(message => message.role === 'user').length
    if (state.current?.list !== list || state.current?.thread !== thread) {
      state.current?.disconnect()
      state.current = undefined
      setAway(false)
      if (!list) return
      let pinned = true
      let frame = 0
      let applied = list.scrollTop
      let started = 0
      let from = 0
      let span = 0
      let ease = (progress: number) => progress
      const bottom = () => Math.max(0, list.scrollHeight - list.clientHeight)
      const stop = () => { pinned = false; cancelAnimationFrame(frame); frame = 0; setAway(bottom() - list.scrollTop > AT_FOOT) }
      const tick = (now: number) => {
        frame = 0
        if (!pinned) return
        const progress = span ? Math.max(0, Math.min(1, (now - started) / span)) : 1
        list.scrollTop = from + (bottom() - from) * ease(progress)
        applied = list.scrollTop
        if (progress < 1) frame = requestAnimationFrame(tick)
      }
      const follow = (fresh = false) => {
        scroll()
        if (fresh) { pinned = true; setAway(false) }
        if (!pinned || frame) return
        from = list.scrollTop
        applied = from
        if (Math.abs(bottom() - from) < 1) return
        span = motionMs('--motion-slow')
        ease = motionEase('--ease')
        started = performance.now()
        frame = requestAnimationFrame(tick)
      }
      const scroll = () => {
        if (Math.abs(list.scrollTop - applied) < 1) return
        if (bottom() - list.scrollTop > AT_FOOT) stop()
        else { pinned = true; setAway(false) }
        applied = list.scrollTop
      }
      const wheel = (event: WheelEvent) => { if (event.deltaY < 0) stop() }
      const key = (event: KeyboardEvent) => { if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) stop() }
      const touch = () => stop()
      list.addEventListener('scroll', scroll, { passive: true })
      list.addEventListener('wheel', wheel, { passive: true })
      list.addEventListener('touchstart', touch, { passive: true })
      list.addEventListener('keydown', key)
      const resized = new ResizeObserver(() => follow())
      const watchChildren = () => {
        resized.disconnect()
        resized.observe(list)
        for (const child of list.children) resized.observe(child)
      }
      const changed = new MutationObserver(records => { if (records.some(record => record.type === 'childList' && record.target === list)) watchChildren(); follow() })
      changed.observe(list, { childList: true, subtree: true, characterData: true })
      watchChildren()
      list.scrollTop = bottom()
      applied = list.scrollTop
      state.current = { list, thread, users, follow, disconnect: () => {
        cancelAnimationFrame(frame)
        resized.disconnect(); changed.disconnect()
        list.removeEventListener('scroll', scroll)
        list.removeEventListener('wheel', wheel)
        list.removeEventListener('touchstart', touch)
        list.removeEventListener('keydown', key)
      } }
    }
    const current = state.current
    if (!current) return
    const fresh = users > current.users
    current.users = users
    current.follow(fresh)
  })
  useEffect(() => () => { state.current?.disconnect(); state.current = undefined }, [])
  return { away, toFoot: useCallback(() => state.current?.follow(true), []) }
}
