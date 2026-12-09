import { beforeAll, describe, expect, it } from 'vitest'
import * as motion from '../src/renderer/src/lib/previewMotion.js'

type Module = typeof import('../src/renderer/src/components/PreviewCard.js')
let card: Module

beforeAll(async () => {
  const engram = new Proxy({}, { get: () => () => () => undefined })
  Object.assign(globalThis, { window: Object.assign(globalThis, { engram }) })
  card = await import('../src/renderer/src/components/PreviewCard.js')
})

function stageWithCanvas(width: number, height: number) {
  const canvas = { width, height }
  return { canvas, stage: { querySelector: (selector: string) => selector === 'canvas' ? canvas : null } as unknown as ParentNode }
}

function paint(size: ReturnType<typeof motion.recordStageSize>, id: string, stage: ParentNode) {
  return motion.recordStageSize(size, id, ...card.paintedSize(stage))
}

describe('preview card stage aspect', () => {
  it('measures a first painted frame at the default canvas size of 300x150 as 2:1', () => {
    expect(motion.stageRatio(null, 'a')).toBe(motion.FALLBACK_RATIO)
    const { stage } = stageWithCanvas(300, 150)
    const ratio = motion.stageRatio(paint(null, 'a', stage), 'a')
    expect(Math.abs(ratio / 2 - 1)).toBeLessThanOrEqual(0.03)
    expect(ratio).not.toBe(motion.FALLBACK_RATIO)
  })

  it('updates the ratio after each paint when the stream size changes mid-stream', () => {
    const { canvas, stage } = stageWithCanvas(1280, 800)
    let size = paint(null, 'a', stage)
    expect(motion.stageRatio(size, 'a')).toBeCloseTo(1280 / 800)
    Object.assign(canvas, { width: 420, height: 760 })
    size = paint(size, 'a', stage)
    expect(motion.stageRatio(size, 'a')).toBeCloseTo(420 / 760)
    Object.assign(canvas, { width: 300, height: 1400 })
    size = paint(size, 'a', stage)
    expect(motion.stageRatio(size, 'a')).toBeCloseTo(300 / 1400)
  })

  it('keeps the same state object when a paint does not change the size', () => {
    const { stage } = stageWithCanvas(420, 760)
    const size = paint(null, 'a', stage)
    expect(paint(size, 'a', stage)).toBe(size)
  })

  it('never lets a card with another frame id inherit the previous ratio', () => {
    const portrait = paint(null, 'a', stageWithCanvas(420, 760).stage)
    expect(motion.stageRatio(portrait, 'b')).toBe(motion.FALLBACK_RATIO)
    const own = paint(portrait, 'b', stageWithCanvas(1280, 800).stage)
    expect(motion.stageRatio(own, 'b')).toBeCloseTo(1280 / 800)
    expect(motion.stageRatio(own, 'a')).toBe(motion.FALLBACK_RATIO)
  })

  it('ignores missing or invalid dimensions', () => {
    expect(motion.recordStageSize(null, 'a', 0, 150)).toBeNull()
    expect(motion.recordStageSize(null, 'a', Number.NaN, 150)).toBeNull()
    expect(card.paintedSize(null)).toEqual([0, 0])
  })

  it('caps the frame by the window through the stylesheet alone, with no observer measuring the chat', async () => {
    const { readFileSync } = await import('node:fs')
    expect(Object.keys(card).sort()).toEqual(['PreviewCard', 'paintedSize', 'previewCaption', 'previewIcon'])
    const source = readFileSync(new URL('../src/renderer/src/components/PreviewCard.tsx', import.meta.url), 'utf8')
    expect(source).not.toMatch(/ResizeObserver|--pc-stage-cap|\.bots-chat/)
    expect(readFileSync(new URL('../src/renderer/src/room.css', import.meta.url), 'utf8')).toContain('calc(min(70vh, 640px) * var(--pc-ratio, 1.6))')
  })
})
