import { useRef, type KeyboardEvent } from 'react'

type NativeKey = { isComposing?: boolean; key?: string; keyCode?: number }

export function keyIsComposing(event: NativeKey): boolean {
  return event.isComposing === true || event.key === 'Process' || event.keyCode === 229
}

export function enterSends(event: { key: string; shiftKey: boolean; repeat: boolean; nativeEvent: NativeKey }): boolean {
  return event.key === 'Enter' && !event.shiftKey && !event.repeat && !keyIsComposing(event.nativeEvent)
}

export function useComposingGuard(): {
  blocks(event: KeyboardEvent): boolean
  onCompositionStart(): void
  onCompositionEnd(): void
} {
  const held = useRef(false)
  return {
    blocks(event) {
      return held.current || keyIsComposing(event.nativeEvent)
    },
    onCompositionStart() { held.current = true },
    onCompositionEnd() {
      held.current = true
      requestAnimationFrame(() => { held.current = false })
    },
  }
}
