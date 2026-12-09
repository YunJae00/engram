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

it('tray glyph is the mascot head in one flat shade: an outlined circle, two eyes, a smile and the hair tuft', () => {
  createTray({ onOpen: vi.fn(), onQuickCapture: vi.fn(), onQuit: vi.fn(), onInstallUpdate: vi.fn() })
  expect(bitmaps.map(({ width, height }) => [width, height])).toEqual([[16, 16], [32, 32]])
  expect(bitmaps[1]?.scaleFactor).toBe(2)
  for (const { buffer, width: size } of bitmaps) {
    const alpha = (x: number, y: number) => buffer[(Math.round(y) * size + Math.round(x)) * 4 + 3]!
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]] as const) expect(alpha(x, y)).toBe(0)
    const shade = buffer[0]
    for (let i = 0; i < buffer.length; i += 4) expect([buffer[i], buffer[i + 1], buffer[i + 2]]).toEqual([shade, shade, shade])
    let [minX, maxX, minY, maxY] = [size, -1, size, -1]
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (alpha(x, y) >= 128) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y) }
    expect(maxX - minX + 1, 'head width').toBeGreaterThanOrEqual(0.75 * size)
    expect(maxY - minY + 1, 'tuft to chin').toBeGreaterThanOrEqual(0.85 * size)
    const row = Array.from({ length: size }, (_, x) => alpha(x, size * 0.55))
    expect(Math.max(...row.slice(0, size / 4)), 'outline on the left').toBeGreaterThan(200)
    expect(Math.max(...row.slice(-size / 4)), 'outline on the right').toBeGreaterThan(200)
    expect(alpha(size * 0.3, size * 0.4), 'the face is open, not filled').toBe(0)
    expect(alpha(size * 0.5, size * 0.52), 'nothing between the eyes').toBe(0)
    expect(alpha(size * 0.12, size * 0.1), 'empty upper left').toBe(0)
    const tuft = Array.from({ length: size * size }, (_, at) => at).filter(at => at % size > size / 2 && Math.floor(at / size) < size * 0.22 && buffer[at * 4 + 3]! >= 128)
    expect(tuft.length, 'hair tuft upper right').toBeGreaterThanOrEqual(size / 8)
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
  expect(shapes, 'outline with the tuft stroke that touches it, the other tuft stroke, two eyes and the smile at 2x').toBe(5)
})
