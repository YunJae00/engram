import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ORBS } from '../../../packages/core/src/bot-character.js'
import { decodePng, encodePng, resample } from '../scripts/gen-engram-char-sizes.mjs'
import { rasterize } from '../scripts/svg-raster.mjs'

type Img = { width: number; height: number; data: Buffer }

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const BUILD = new URL('../build/', import.meta.url)
const RENDERER = new URL('../src/renderer/src/', import.meta.url)
const SIZES = [1024, 512, 256, 128, 64, 48, 40, 32, 24, 20, 16]

const lavender = (img: Img, i: number) => Math.abs(img.data[i]! - 0xE6) <= 2 && Math.abs(img.data[i + 1]! - 0xE4) <= 2 && Math.abs(img.data[i + 2]! - 0xEF) <= 2
const white = (img: Img, i: number) => img.data[i + 3] === 255 && img.data[i]! >= 235 && img.data[i + 1]! >= 235 && img.data[i + 2]! >= 235
const violet = (img: Img, i: number) => img.data[i + 3] === 255 && img.data[i + 2]! - img.data[i + 1]! >= 120
const master = rasterize(readFileSync(new URL('icon.svg', BUILD), 'utf8')) as Img

function icoEntry(size: number): Img {
  const ico = readFileSync(new URL('icon.ico', BUILD))
  for (let index = 0; index < ico.readUInt16LE(4); index++) {
    const entry = 6 + index * 16
    if ((ico[entry] || 256) !== size) continue
    const offset = ico.readUInt32LE(entry + 12)
    return decodePng(ico.subarray(offset, offset + ico.readUInt32LE(entry + 8)), `ico ${size}`)
  }
  throw new Error(`icon.ico has no ${size}px entry`)
}

function figures(img: Img) {
  const n = img.width
  const seen = new Uint8Array(n * n)
  let count = 0
  for (let s = 0; s < n * n; s++) {
    if (seen[s] || img.data[s * 4 + 3] < 128) continue
    count++
    const stack = [s]; seen[s] = 1
    while (stack.length) {
      const p = stack.pop()!, x = p % n
      for (const q of [x + 1 < n ? p + 1 : -1, x > 0 ? p - 1 : -1, p + n, p - n]) {
        if (q >= 0 && q < n * n && !seen[q] && img.data[q * 4 + 3] >= 128) { seen[q] = 1; stack.push(q) }
      }
    }
  }
  return count
}

describe('orb and icon masters', () => {
  it('pins the 8 orb ids in order, with no character PNG left in the repo', () => {
    expect(ORBS).toEqual(['orb-violet', 'orb-blue', 'orb-teal', 'orb-green', 'orb-amber', 'orb-rose', 'orb-lilac', 'orb-silver'])
    expect(existsSync(new URL('assets/engram-chars', RENDERER))).toBe(false)
    expect(execFileSync('git', ['ls-files', '--', 'apps/desktop/src/renderer/src/assets/engram-chars'], { cwd: ROOT, encoding: 'utf8' }).trim()).toBe('')
  })

  it('rasterizes one transparent 1024 RGBA icon master with a single body and an edge of the body colour alone', () => {
    expect([master.width, master.height, master.data.length]).toEqual([1024, 1024, 1024 * 1024 * 4])
    const a = (x: number, y: number) => master.data[(y * 1024 + x) * 4 + 3]
    for (const [x, y] of [[0, 0], [1023, 0], [0, 1023], [1023, 1023]]) expect(a(x, y), 'corner').toBe(0)
    for (const [x, y] of [[512, 512], [512, 0], [0, 512], [1023, 512], [512, 1023]]) expect(a(x, y), 'body').toBe(255)
    expect(figures(master), 'figures').toBe(1)
    let fringe = 0
    for (let i = 0; i < master.data.length; i += 4) {
      const al = master.data[i + 3]
      if (al > 0 && al < 255 && !lavender(master, i)) fringe++
    }
    expect(fringe, 'fringe on the rounded edge').toBe(0)
  })

  it('draws the blob over most of the square with its two eyes in its upper half', () => {
    let coat = 0, eyes = 0
    for (let i = 0; i < master.data.length; i += 4) {
      if (violet(master, i)) coat++
      if (white(master, i) && i / 4 / 1024 < 600) eyes++
    }
    expect(coat).toBeGreaterThan(1024 * 1024 * 0.3)
    expect(eyes).toBeGreaterThan(40_000)
  })

  it('keeps the stored ids as data only: the renderer ships no stylesheet or component for them', () => {
    expect(new Set(ORBS).size).toBe(8)
    for (const gone of ['bot-orb.css', 'bot-avatar.css', 'components/BotOrb.tsx', 'components/BotAvatar.tsx', 'lib/orbWave.ts', 'lib/botAvatar.ts']) expect(existsSync(new URL(gone, RENDERER)), gone).toBe(false)
    expect(readFileSync(new URL('answer.css', RENDERER), 'utf8')).not.toMatch(/url\(|\.png|data-orb|data-character/)
  })
})

describe('icon sizes', () => {
  it('encodes and decodes every size losslessly with transparent corners', () => {
    for (const size of SIZES) {
      const img = resample(master, size) as Img
      const back = decodePng(encodePng(size, img.data), `${size}`) as Img
      expect([back.width, back.height], `${size}`).toEqual([size, size])
      expect(back.data.equals(img.data), `${size} round trip`).toBe(true)
      expect(back.data[3], `${size} corner`).toBe(0)
      expect(back.data[((size >> 1) * size + (size >> 1)) * 4 + 3], `${size} centre`).toBe(255)
    }
  })

  it('draws every Windows size from the one master', () => {
    for (const size of [16, 24, 32, 48, 64, 128, 256]) expect(icoEntry(size).data.equals((resample(master, size) as Img).data), `${size}`).toBe(true)
  })

  it('keeps a centred blob and its two eyes on the 24px icon', () => {
    const img = icoEntry(24)
    const found = { coat: 0, x: 0, eyes: 0 }
    for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) {
      const i = (y * 24 + x) * 4
      if (violet(img, i)) { found.coat++; found.x += x }
      if (white(img, i) && y < 14) found.eyes++
    }
    expect(found.coat).toBeGreaterThanOrEqual(150)
    expect(found.eyes).toBeGreaterThanOrEqual(4)
    expect(Math.abs(found.x / found.coat - 11.5)).toBeLessThan(1.5)
  })

  it('fails loudly on a bad SVG or PNG instead of drawing something else', () => {
    expect(() => rasterize('<svg viewBox="0 0 8 8"><rect id="body" width="8" height="8" fill="#000000"/><text>a</text></svg>')).toThrow(/unsupported/)
    expect(() => rasterize('<svg viewBox="0 0 8 8"><circle cx="4" cy="4" r="2" fill="#ffffff"/></svg>')).toThrow(/body/)
    expect(() => rasterize('not an svg')).toThrow(/unsupported content/)
    expect(() => decodePng(Buffer.from('not a png'), 'bad')).toThrow('bad: not a PNG')
    const png = encodePng(16, (resample(master, 16) as Img).data)
    expect(() => decodePng(png.subarray(0, png.length - 20), 'cut')).toThrow(/cut: (truncated|corrupt|missing)/)
  })
})
