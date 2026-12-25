import { expect, it, vi } from 'vitest'

const bitmaps = vi.hoisted(() => [] as { buffer: Buffer; width: number; height: number; scaleFactor?: number }[])
const menus = vi.hoisted(() => [] as { label?: string; accelerator?: string; click?: () => void }[][])
vi.mock('electron', () => ({
  Menu: { buildFromTemplate: (items: (typeof menus)[number]) => { menus.push(items) } },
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
import { ko } from '../src/renderer/src/i18n-ko.js'

it('tray glyph is the blob mark in one flat shade: a filled drop with a tip on top and two eyes cut out of it', () => {
  createTray({ onOpen: vi.fn(), onVoice: vi.fn(), onQuit: vi.fn(), onInstallUpdate: vi.fn() }, (key, vars) => `${ko[key]}${vars ? ` ${vars['version']}` : ''}`)
  expect(bitmaps.map(({ width, height }) => [width, height])).toEqual([[16, 16], [32, 32]])
  expect(bitmaps[1]?.scaleFactor).toBe(2)
  for (const { buffer, width: size } of bitmaps) {
    const alpha = (x: number, y: number) => buffer[(Math.round(y) * size + Math.round(x)) * 4 + 3]!
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]] as const) expect(alpha(x, y)).toBe(0)
    const shade = buffer[0]
    for (let i = 0; i < buffer.length; i += 4) expect([buffer[i], buffer[i + 1], buffer[i + 2]]).toEqual([shade, shade, shade])
    let [minX, maxX, minY, maxY] = [size, -1, size, -1]
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (alpha(x, y) >= 128) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y) }
    expect(maxX - minX + 1, 'blob width').toBeGreaterThanOrEqual(0.6 * size)
    expect(maxY - minY + 1, 'tip to foot').toBeGreaterThanOrEqual(0.75 * size)
    expect(alpha(size * 0.5, size * 0.72), 'the blob is filled below the eyes').toBeGreaterThan(200)
    expect(alpha(size * 0.2, size * 0.12), 'the tip leaves the upper corners empty').toBe(0)
    expect(alpha(size * 0.8, size * 0.12), 'the tip leaves the upper corners empty').toBe(0)
  }
  const big = bitmaps[1]!
  const holes = new Set<number>()
  const seen = new Uint8Array(32 * 32)
  for (let s = 0; s < 32 * 32; s++) {
    if (seen[s] || big.buffer[s * 4 + 3]! >= 128) continue
    let edge = false
    const cells = [s], stack = [s]; seen[s] = 1
    while (stack.length) {
      const p = stack.pop()!, x = p % 32
      if (x === 0 || x === 31 || p < 32 || p >= 992) edge = true
      for (const q of [x < 31 ? p + 1 : -1, x > 0 ? p - 1 : -1, p + 32, p - 32]) if (q >= 0 && q < 1024 && !seen[q] && big.buffer[q * 4 + 3]! < 128) { seen[q] = 1; stack.push(q); cells.push(q) }
    }
    if (!edge) holes.add(s)
  }
  expect(holes.size, 'two eyes cut out of the blob at 2x').toBe(2)
})

it('the voice item is the first item of the tray menu, also when an update is waiting, with the label it was given and the global shortcut', () => {
  const onVoice = vi.fn()
  const tray = createTray({ onOpen: vi.fn(), onVoice, onQuit: vi.fn(), onInstallUpdate: vi.fn() }, (key, vars) => `${ko[key]}${vars ? ` ${vars['version']}` : ''}`)
  tray.setUpdateReady('9.9.9')
  for (const menu of menus.slice(-2)) expect(menu[0]).toMatchObject({ label: '말로 시키기', accelerator: 'CommandOrControl+Shift+Space' })
  expect(menus.at(-1)!.map(item => item.label).filter(Boolean).every(label => /[가-힣]/.test(label!))).toBe(true)
  menus.at(-1)![0]!.click!()
  expect(onVoice).toHaveBeenCalledOnce()
})
