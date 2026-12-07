import { expect, it, vi } from 'vitest'

const bitmaps = vi.hoisted(() => [] as { buffer: Buffer; width: number; height: number; scaleFactor?: number }[])
vi.mock('electron', () => ({
  Menu: { buildFromTemplate: vi.fn() },
  Tray: class { setToolTip = vi.fn(); setContextMenu = vi.fn(); on = vi.fn() },
  nativeImage: {
    createFromBitmap(buffer: Buffer, dimensions: { width: number; height: number }) {
      bitmaps.push({ buffer, ...dimensions })
      return {
        addRepresentation(image: (typeof bitmaps)[number]) { bitmaps.push(image) },
        setTemplateImage: vi.fn(),
      }
    },
  },
}))
import { createTray } from '../src/main/tray.js'

it('tray glyph is two overlapping speech bubbles with a gap between them', () => {
  createTray({ onOpen: vi.fn(), onQuickCapture: vi.fn(), onQuit: vi.fn(), onInstallUpdate: vi.fn() })
  expect(bitmaps.map(({ width, height }) => [width, height])).toEqual([[16, 16], [32, 32]])
  expect(bitmaps[1]?.scaleFactor).toBe(2)
  for (const { buffer, width: size } of bitmaps) {
    const alpha = (x: number, y: number) => buffer[(y * size + x) * 4 + 3]!
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]] as const) expect(alpha(x, y)).toBe(0)
    const shade = buffer[0]
    for (let i = 0; i < buffer.length; i += 4) expect([buffer[i], buffer[i + 1], buffer[i + 2]]).toEqual([shade, shade, shade])
    let [minX, maxX] = [size, -1]
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (alpha(x, y) >= 128) { minX = Math.min(minX, x); maxX = Math.max(maxX, x) }
    expect(maxX - minX + 1).toBeGreaterThanOrEqual(0.85 * size)
    expect(alpha(size / 4, size / 4), 'back bubble upper left').toBeGreaterThan(200)
    expect(alpha(Math.round(size * 0.68), Math.round(size * 0.66)), 'front bubble lower right').toBeGreaterThan(200)
    expect(alpha(Math.round(size * 0.85), Math.round(size * 0.15)), 'empty upper right').toBe(0)
  }
  const big = bitmaps[1]!
  const seen = new Uint8Array(32 * 32)
  let shapes = 0
  for (let s = 0; s < 32 * 32; s++) {
    if (seen[s] || big.buffer[s * 4 + 3]! < 128) continue
    shapes++
    const stack = [s]; seen[s] = 1
    while (stack.length) {
      const p = stack.pop()!, x = p % 32
      for (const q of [x < 31 ? p + 1 : -1, x > 0 ? p - 1 : -1, p + 32, p - 32]) if (q >= 0 && q < 1024 && !seen[q] && big.buffer[q * 4 + 3]! >= 128) { seen[q] = 1; stack.push(q) }
    }
  }
  expect(shapes, 'back and front bubble are separate shapes at 2x').toBe(2)
})
