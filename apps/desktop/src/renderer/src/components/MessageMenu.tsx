import { useEffect, useRef, type KeyboardEvent } from 'react'
import { messageWords } from 'core/src/attached-names'
import type { BotMessage } from '../lib/botThreads.js'
import { threadT, type ThreadLang } from '../lib/threadLang.js'

export const copyMessage = (message: BotMessage): void => { void window.engram.copyText(messageWords(message.text, message.attachments)).catch(() => undefined) }

const WIDTH = 132, ROW = 40

export function MessageMenu({ at, lang, onCopy, onReply, onClose }: { at: { x: number; y: number }; lang: ThreadLang; onCopy(): void; onReply?: (() => void) | undefined; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null), t = threadT(lang)
  useEffect(() => {
    const before = document.activeElement
    box.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const away = (event: globalThis.MouseEvent) => { if (!box.current?.contains(event.target as Node)) onClose() }
    window.addEventListener('mousedown', away)
    window.addEventListener('blur', onClose)
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('blur', onClose); if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true }) }
  }, [])
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...box.current?.querySelectorAll<HTMLButtonElement>('button') ?? []], here = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); items[(here + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus() }
  }
  const left = Math.max(0, Math.min(at.x, window.innerWidth - WIDTH - 8)), top = Math.max(0, Math.min(at.y, window.innerHeight - (onReply ? 2 : 1) * ROW - 16))
  return <div ref={box} className="message-menu" role="menu" data-testid="message-menu" data-motion="enter" style={{ left, top }} onKeyDown={keys}>
    <button type="button" role="menuitem" data-testid="message-copy" onClick={() => { onClose(); onCopy() }}>{t('message.copy')}</button>
    {onReply && <button type="button" role="menuitem" data-testid="message-reply" onClick={() => { onClose(); onReply() }}>{t('reply.action')}</button>}
  </div>
}
