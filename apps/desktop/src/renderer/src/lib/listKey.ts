export type ListKey = { to: 'new' } | { to: 'search' } | { to: 'row'; at: number } | { to: 'step'; by: 1 | -1 }

export function listKey(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing' | 'keyCode'>,
): ListKey | null {
  if (e.isComposing === true || e.keyCode === 229 || e.shiftKey) return null
  const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase()
  if (mod && !e.altKey) {
    if (key === 'n') return { to: 'new' }
    if (key === 'k' || key === 'f') return { to: 'search' }
    if (/^[1-9]$/.test(key)) return { to: 'row', at: Number(key) - 1 }
  }
  if (e.altKey && !mod && (key === 'arrowup' || key === 'arrowdown')) return { to: 'step', by: key === 'arrowup' ? -1 : 1 }
  return null
}
