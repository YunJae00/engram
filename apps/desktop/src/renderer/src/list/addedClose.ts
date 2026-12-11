export const ADDED_CLOSE_MS = 1200

export function armAddedClose(added: string | undefined, close: () => void): () => void {
  if (!added) return () => undefined
  const timer = setTimeout(close, ADDED_CLOSE_MS)
  return () => clearTimeout(timer)
}
