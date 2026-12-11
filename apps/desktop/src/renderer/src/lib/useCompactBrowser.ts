import { useLayoutEffect, useRef } from 'react'
import { useWebPane, webPane } from './webPane.js'

export function compactBrowser(width: number, height: number): boolean {
  return width < 980 || height < 560
}

export function useCompactBrowser(lane: string) {
  const host = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const element = host.current
    if (!element) return
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      webPane.resize(lane, compactBrowser(bounds.width, bounds.height))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [lane])
  return { compact: useWebPane(lane).compact, host }
}
