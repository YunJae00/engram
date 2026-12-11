import { useEffect, useState } from 'react'
import { api } from '../api.js'
import type { NativeSurfaceDto } from '../../../shared/types.js'

let enabled: Promise<boolean> | undefined
export function useNativeBrowser(): boolean {
  const [value, setValue] = useState(false)
  useEffect(() => {
    let alive = true
    enabled ??= api.nativeEnabled().catch(() => false)
    void enabled.then((native) => { if (alive) setValue(native) })
    return () => { alive = false }
  }, [])
  return value
}

const surfaces = new Map<HTMLElement, string>()
const visibility = new Map<HTMLElement, (placed: string | null) => void>()
let timer: ReturnType<typeof setInterval> | undefined
let last = ''
let sent = 0
let placing: Promise<void> = Promise.resolve()
let changes: MutationObserver | undefined
let sizes: ResizeObserver | undefined
let frame: number | undefined

function schedule(): void {
  frame ??= requestAnimationFrame(() => { frame = undefined; measure() })
}

function focusShell(event: Event): void {
  if (!(event.target instanceof Element) || event.target.closest('[data-testid="native-browser-surface"]')) return
  api.nativeFocusShell()
}

function scroll(event: Event): void {
  if (event.target === document || [...surfaces.keys()].some(element => event.target instanceof Element && event.target.contains(element))) schedule()
}

export const OVERLAY_SELECTOR = 'dialog[open], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="dialog"], .computer-status'

function measure(): void {
  const result: NativeSurfaceDto[] = []
  const overlays = [...document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)]
  for (const [element, lane] of surfaces) {
    if (element.closest('[hidden], [inert], [data-motion]') || getComputedStyle(element).visibility === 'hidden') continue
    const full = element.getBoundingClientRect()
    let left = Math.max(0, full.left), top = Math.max(0, full.top)
    let right = Math.min(innerWidth, full.right), bottom = Math.min(innerHeight, full.bottom)
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      const box = parent.getBoundingClientRect()
      if (/hidden|clip|auto|scroll/.test(style.overflowX)) { left = Math.max(left, box.left + parent.clientLeft); right = Math.min(right, box.left + parent.clientLeft + parent.clientWidth) }
      if (/hidden|clip|auto|scroll/.test(style.overflowY)) { top = Math.max(top, box.top + parent.clientTop); bottom = Math.min(bottom, box.top + parent.clientTop + parent.clientHeight) }
    }
    const rect = { x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top }
    if (rect.width < 16 || rect.height < 16) continue
    if (overlays.some((overlay) => {
      if (overlay.contains(element)) return false
      if (getComputedStyle(overlay).visibility === 'hidden') return false
      const box = overlay.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top
    })) continue
    const clear = overlays.length === 0 || [0.02, 0.5, 0.98].every((fx) => [0.02, 0.5, 0.98].every((fy) => {
      const top = document.elementFromPoint(rect.x + rect.width * fx, rect.y + rect.height * fy)
      return top === element || (top !== null && element.contains(top))
    }))
    const page = element.dataset['page']
    if (clear) result.push({ lane, ...(page ? { page } : {}), x: full.x, y: full.y, width: full.width, height: full.height, clip: { x: left - full.x, y: top - full.y, width: rect.width, height: rect.height } })
  }
  const next = JSON.stringify(result)
  if (next !== last || Date.now() - sent >= 1000) {
    last = next
    sent = Date.now()
    placing = api.nativeLayout(result).catch(() => { last = '' })
  }
  for (const [element, callback] of visibility) {
    const rect = result.find(item => item.lane === surfaces.get(element))
    if (!rect) callback(null)
    else void placing.then(() => { if (last === next && visibility.get(element) === callback) callback(rect.page ?? '') })
  }
}

export function mountNativeSurface(element: HTMLElement, lane: string, onPlaced?: (placed: string | null) => void): () => void {
  surfaces.set(element, lane)
  if (onPlaced) visibility.set(element, onPlaced)
  if (!timer) {
    timer = setInterval(measure, 1000)
    document.addEventListener('pointerdown', focusShell, true)
    document.addEventListener('focusin', focusShell, true)
    changes = new MutationObserver(records => {
      if (records.some(record => !(record.target instanceof Element) || !record.target.closest('.list-window'))) schedule()
    })
    changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'role', 'open', 'data-motion', 'data-page'] })
    sizes = new ResizeObserver(schedule)
    window.addEventListener('focus', measure)
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', scroll, true)
    document.addEventListener('transitionend', schedule, true)
  }
  sizes?.observe(element)
  measure()
  return () => {
    surfaces.delete(element)
    visibility.delete(element)
    sizes?.unobserve(element)
    measure()
    if (!surfaces.size) {
      clearInterval(timer); timer = undefined
      document.removeEventListener('pointerdown', focusShell, true)
      document.removeEventListener('focusin', focusShell, true)
      changes?.disconnect(); changes = undefined
      sizes?.disconnect(); sizes = undefined
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      window.removeEventListener('focus', measure)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', scroll, true)
      document.removeEventListener('transitionend', schedule, true)
    }
  }
}

export function tabChange(placed: string, tab: string, loading: boolean, active: boolean, open: boolean): 'stay' | 'drop' | 'cut' | 'fade' {
  if (placed === tab) return 'stay'
  if (placed && !open) return 'drop'
  if (tab && loading) return 'stay'
  return active && placed && tab ? 'fade' : 'cut'
}

export async function crossFade(from: string, to: string, shot: (tab: string) => Promise<string | null>, show: (images: string[]) => void, wait: () => Promise<void>): Promise<void> {
  const left = await shot(from)
  if (!left) return
  show([left])
  const arrived = await shot(to)
  if (!arrived) return
  show([left, arrived])
  await wait()
}
