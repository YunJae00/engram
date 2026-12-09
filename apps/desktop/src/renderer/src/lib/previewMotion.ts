export const FALLBACK_RATIO = 16 / 10
export const HOLD_MS = 1200
const MEMORY_LIMIT = 48
export type StageSize = { id: string; width: number; height: number }
type Painted = { size: StageSize | null; image?: string }
const memory = new Map<string, Painted>()

export function recordStageSize(previous: StageSize | null, id: string, width: number, height: number): StageSize | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return previous
  if (previous && previous.id === id && previous.width === width && previous.height === height) return previous
  return { id, width, height }
}

export function stageRatio(size: StageSize | null, id: string): number {
  return size && size.id === id ? size.width / size.height : FALLBACK_RATIO
}

export function rememberPaint(lane: string, id: string, width: number, height: number, image?: string): boolean {
  const key = `${lane}\n${id}`
  const previous = memory.get(key)
  const size = recordStageSize(previous?.size ?? null, id, width, height)
  const kept = image?.startsWith('data:image/') ? image : previous?.image
  memory.delete(key)
  memory.set(key, { size, image: kept })
  for (const oldest of memory.keys()) {
    if (memory.size <= MEMORY_LIMIT) break
    memory.delete(oldest)
  }
  return size !== (previous?.size ?? null)
}

export function recallPaint(lane: string, id: string): Painted | undefined {
  return memory.get(`${lane}\n${id}`)
}

export function shownRatio(size: StageSize | null | undefined, id: string, held: number): number {
  return size && size.id === id ? stageRatio(size, id) : held
}

export function heldLayers(phase: string, front: 'img' | 'canvas' | 'none', own?: string, previous?: string): Array<{ key: 'previous' | 'own'; image: string }> {
  if (phase !== 'ready' && phase !== 'delayed' && phase !== 'waiting') return []
  const layers: Array<{ key: 'previous' | 'own'; image: string }> = []
  if (front !== 'none' && previous && previous !== own) layers.push({ key: 'previous', image: previous })
  if (own && front !== 'img') layers.push({ key: 'own', image: own })
  return layers
}
