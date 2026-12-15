import { useEffect, useRef, type RefObject } from 'react'

export function useModal(onClose: () => void): RefObject<HTMLDivElement> {
  const scrim = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])
  useEffect(() => {
    const held: HTMLElement[] = []
    for (let node: HTMLElement | null = scrim.current; node && node !== document.body; node = node.parentElement) {
      for (const beside of node.parentElement?.children ?? []) if (beside !== node && beside instanceof HTMLElement && !beside.inert) { beside.inert = true; held.push(beside) }
    }
    return () => { for (const one of held) one.inert = false }
  }, [])
  return scrim
}
