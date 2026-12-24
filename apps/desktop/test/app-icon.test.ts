import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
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
import { decodePng } from '../scripts/gen-engram-char-sizes.mjs'
import { rasterize } from '../scripts/svg-raster.mjs'

function png(buffer: Buffer) {
  expect(buffer.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  expect(buffer[24]).toBe(8)
  expect(buffer[25]).toBe(6)
  const parts: Buffer[] = []
  for (let offset = 8; offset < buffer.length;) {
    const size = buffer.readUInt32BE(offset)
    if (buffer.toString('ascii', offset + 4, offset + 8) === 'IDAT') parts.push(buffer.subarray(offset + 8, offset + 8 + size))
    offset += 12 + size
  }
  const rows = inflateSync(Buffer.concat(parts))
  expect(rows.length).toBe(height * (width * 4 + 1))
  for (let row = 0; row < height; row++) expect(rows[row * (width * 4 + 1)]).toBe(0)
  const alpha = (x: number, y: number) => rows[y * (width * 4 + 1) + 1 + x * 4 + 3]
  expect(alpha(0, 0)).toBe(0)
  expect(alpha(width - 1, height - 1)).toBe(0)
  expect(alpha(Math.floor(width / 2), Math.floor(height / 2))).toBe(255)
  return { width, height }
}

it('ships transparent rounded-square artwork at every declared desktop size', () => {
  const build = new URL('../build/', import.meta.url)
  expect(png(readFileSync(new URL('icon.png', build)))).toEqual({ width: 512, height: 512 })
  const set = new URL('Engram.xcassets/AppIcon.appiconset/', build)
  const catalog = JSON.parse(readFileSync(new URL('Contents.json', set), 'utf8')) as {
    images: { size: string; scale: string; filename: string }[]
  }
  expect(catalog.images).toHaveLength(10)
  for (const image of catalog.images) {
    const size = Number.parseInt(image.size) * Number.parseInt(image.scale)
    expect(png(readFileSync(new URL(image.filename, set)))).toEqual({ width: size, height: size })
  }
  const ico = readFileSync(new URL('icon.ico', build))
  expect(ico.readUInt16LE(0)).toBe(0)
  expect(ico.readUInt16LE(2)).toBe(1)
  const sizes = [256, 128, 64, 48, 32, 24, 16]
  expect(ico.readUInt16LE(4)).toBe(sizes.length)
  for (const [index, size] of sizes.entries()) {
    const entry = 6 + index * 16
    expect(ico[entry] || 256).toBe(size)
    expect(ico[entry + 1] || 256).toBe(size)
    const offset = ico.readUInt32LE(entry + 12)
    const length = ico.readUInt32LE(entry + 8)
    expect(offset + length).toBeLessThanOrEqual(ico.length)
    expect(png(ico.subarray(offset, offset + length))).toEqual({ width: size, height: size })
  }
})

const ICNS: Record<string, string> = { ic04: '16x16', ic05: '32x32', ic07: '128x128', ic08: '256x256', ic09: '512x512', ic10: '512x512@2x', ic11: '16x16@2x', ic12: '32x32@2x', ic13: '128x128@2x', ic14: '256x256@2x' }
const ICONSET = new URL('../build/Engram.xcassets/AppIcon.appiconset/', import.meta.url)
const iconsetPixels = (name: string) => decodePng(readFileSync(new URL(`icon_${name}.png`, ICONSET)), name)

function icnsEntries() {
  const icns = readFileSync(new URL('../build/icon.icns', import.meta.url))
  expect(icns.toString('ascii', 0, 4)).toBe('icns')
  expect(icns.readUInt32BE(4)).toBe(icns.length)
  const entries: Record<string, Buffer> = {}
  for (let offset = 8; offset < icns.length; offset += icns.readUInt32BE(offset + 4)) entries[icns.toString('ascii', offset, offset + 4)] = icns.subarray(offset + 8, offset + icns.readUInt32BE(offset + 4))
  return entries
}

function unpackArgb(data: Buffer, px: number): Buffer {
  expect(data.toString('ascii', 0, 4)).toBe('ARGB')
  const flat: number[] = []
  for (let at = 4; at < data.length;) {
    const control = data[at++]!
    if (control < 128) { flat.push(...data.subarray(at, at + control + 1)); at += control + 1 } else { flat.push(...Array<number>(control - 125).fill(data[at++]!)) }
  }
  expect(flat.length).toBe(px * px * 4)
  const out = Buffer.alloc(px * px * 4)
  for (let i = 0; i < px * px; i++) for (const [plane, channel] of [3, 0, 1, 2].entries()) out[i * 4 + channel] = flat[plane * px * px + i]!
  return out
}

it('ships a macOS icon file holding every size, 16 through 1024 with their 2x forms, each the catalog artwork', () => {
  const entries = icnsEntries()
  expect(Object.keys(entries).sort()).toEqual(Object.keys(ICNS).sort())
  for (const [type, name] of Object.entries(ICNS)) {
    const want = iconsetPixels(name)
    const got = type === 'ic04' || type === 'ic05' ? unpackArgb(entries[type]!, want.width) : decodePng(entries[type]!, type).data
    expect(got.equals(want.data), `${type} is icon_${name}.png`).toBe(true)
  }
})

it.skipIf(process.platform !== 'darwin')('the macOS icon file opens in iconutil and gives back all ten sizes', () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  mkdirSync(tmp, { recursive: true })
  const out = join(mkdtempSync(join(tmp, 'app-icon-icns-')), 'icon.iconset')
  execFileSync('iconutil', ['--convert', 'iconset', '--output', out, fileURLToPath(new URL('../build/icon.icns', import.meta.url))], { stdio: 'pipe' })
  expect(readdirSync(out).sort()).toEqual(Object.values(ICNS).map(name => `icon_${name}.png`).sort())
  for (const name of Object.values(ICNS)) {
    const got = decodePng(readFileSync(join(out, `icon_${name}.png`)), name), want = iconsetPixels(name)
    expect(got.width, name).toBe(want.width)
    for (let i = 0; i < want.data.length; i += 4) {
      if (got.data[i + 3] !== want.data[i + 3]) throw new Error(`${name} alpha differs at ${i / 4}`)
      if (want.data[i + 3] === 255 && !got.data.subarray(i, i + 3).equals(want.data.subarray(i, i + 3))) throw new Error(`${name} colour differs at ${i / 4}`)
    }
  }
})

const iconFiles = (source: string) => source.split('\n').filter(line => /\bicon\s*:|createFromPath\(|setIcon\(|setOverlayIcon\(/i.test(line)).flatMap(line => [...line.matchAll(/['"`]([^'"`]*\.(?:png|ico|icns))['"`]/g)].map(match => basename(match[1]!)))

it('every icon the package config and the main process name is a file that exists, and macOS gets the icon file', () => {
  const desktop = fileURLToPath(new URL('../', import.meta.url))
  const config = readFileSync(join(desktop, 'electron-builder.yml'), 'utf8')
  const named = [...config.matchAll(/^\s+icon:\s*(\S+)$/gm)].map(match => match[1]!)
  expect(config).toMatch(/\nmac:\n(?: {2}.*\n)*? {2}icon: build\/icon\.icns\n/)
  expect(config).toMatch(/\n {2}buildResources: build\n/)
  for (const file of [...named, 'build/icon.ico', 'build/icon.png']) expect(existsSync(join(desktop, file)), file).toBe(true)
  expect(readFileSync(join(desktop, 'build/installer.nsh'), 'utf8')).toMatch(/\n!macro customInstall\n {2}System::Call 'shell32::SHChangeNotify\(i 0x08000000, i 0, p 0, p 0\)'\n!macroend\n/)
  expect(iconFiles("new BrowserWindow({ icon: join(__dirname, '../../build/window.png') })\ntray.setImage(x)\napp.dock.setIcon(`${dir}/dock.icns`)\nnativeImage.createFromPath(\"note.ico\")\nsave('friend-link.png')")).toEqual(['window.png', 'dock.icns', 'note.ico'])
  const main = join(desktop, 'src/main')
  const sources = (readdirSync(main, { recursive: true }) as string[]).filter(file => file.endsWith('.ts'))
  expect(sources.length).toBeGreaterThan(50)
  for (const source of sources) for (const file of iconFiles(readFileSync(join(main, source), 'utf8'))) expect(existsSync(join(desktop, 'build', file)), `${source} names ${file}`).toBe(true)
})

it('draws visible transparent tray glyphs for standard and high-density displays', () => {
  bitmaps.length = 0
  createTray({ onOpen: vi.fn(), onVoice: vi.fn(), onQuit: vi.fn(), onInstallUpdate: vi.fn() }, 'Speak a request')
  expect(bitmaps.map(({ width, height }) => [width, height])).toEqual([[16, 16], [32, 32]])
  expect(bitmaps[1]?.scaleFactor).toBe(2)
  for (const { buffer, width, height } of bitmaps) {
    expect(buffer.length).toBe(width * height * 4)
    const alpha = [...buffer].filter((_, index) => index % 4 === 3)
    expect(alpha[0]).toBe(0)
    expect(alpha.at(-1)).toBe(0)
    expect(alpha.filter(value => value >= 128).length).toBeGreaterThan(width * height / 6)
    expect(alpha.some(value => value > 0 && value < 255)).toBe(true)
  }
  const big = bitmaps[1]!, alphaAt = (x: number, y: number) => big.buffer[(y * 32 + x) * 4 + 3]!
  expect(alphaAt(13, 14), 'left eye is cut out of the blob').toBeLessThan(64)
  expect(alphaAt(20, 14), 'right eye is cut out of the blob').toBeLessThan(64)
  expect(alphaAt(16, 22), 'blob below the eyes').toBeGreaterThan(200)
  expect(alphaAt(16, 3), 'blob tip').toBeGreaterThan(100)
})

type Img = { width: number; height: number; data: Buffer }

function icoEntry(size: number): Img {
  const ico = readFileSync(new URL('../build/icon.ico', import.meta.url))
  for (let index = 0; index < ico.readUInt16LE(4); index++) {
    const entry = 6 + index * 16
    if ((ico[entry] || 256) !== size) continue
    const offset = ico.readUInt32LE(entry + 12)
    return decodePng(ico.subarray(offset, offset + ico.readUInt32LE(entry + 8)), `ico ${size}`)
  }
  throw new Error(`icon.ico has no ${size}px entry`)
}

const at = (img: Img, x: number, y: number) => (y * img.width + x) * 4
const near = (img: Img, i: number, hex: string) => [1, 3, 5].every((from, c) => Math.abs(img.data[i + c]! - Number.parseInt(hex.slice(from, from + 2), 16)) <= 24) && img.data[i + 3] === 255
const LAVENDER = '#E6E4EF', VIOLET = '#8452F2', WHITE = '#FFFFFF'

function blob(img: Img) {
  const found = { coat: 0, eyes: 0, x: 0, y: 0 }, W = img.width
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const i = at(img, x, y)
    if (near(img, i, VIOLET)) { found.coat++; found.x += x / W; found.y += y / W }
    if (near(img, i, WHITE) && y < W * 0.6) found.eyes++
  }
  found.x /= found.coat || 1; found.y /= found.coat || 1
  return found
}

it('draws the blob mark the app draws itself, violet with two white eyes, on a lavender rounded square at every Windows and package size', () => {
  const icons: Img[] = [decodePng(readFileSync(new URL('../build/icon.png', import.meta.url)), 'icon.png'), ...[256, 128, 64, 48, 32, 24, 16].map(icoEntry)]
  for (const img of icons) {
    const W = img.width
    for (const [x, y] of [[0, W >> 1], [W >> 1, 0], [W - 1, W >> 1], [W >> 1, W - 1]]) expect(near(img, at(img, x, y), LAVENDER), `${W}px lavender body at ${x},${y}`).toBe(true)
    expect(img.data[3], `${W}px rounded corner`).toBe(0)
    const found = blob(img)
    expect(found.coat, `${W}px blob`).toBeGreaterThanOrEqual(W * W * 0.25)
    expect(found.eyes, `${W}px eyes`).toBeGreaterThanOrEqual(W === 16 ? 2 : W * W * 0.02)
    expect(Math.abs(found.x - 0.5), `${W}px blob centred`).toBeLessThan(0.05)
    expect(near(img, at(img, W >> 1, Math.round(W * 0.75)), VIOLET), `${W}px blob below the eyes`).toBe(true)
  }
  const mac = decodePng(icnsEntries()['ic10']!, 'ic10')
  expect(near(mac, at(mac, 110, 512), LAVENDER)).toBe(true)
  expect(mac.data[at(mac, 50, 512) + 3]).toBe(0)
})

it('keeps the blob and its eyes visible at 16px and 16@2x', () => {
  const set = new URL('../build/Engram.xcassets/AppIcon.appiconset/', import.meta.url)
  for (const img of [decodePng(readFileSync(new URL('icon_16x16@2x.png', set)), '16@2x'), icoEntry(16), icoEntry(32)]) {
    const found = blob(img)
    expect(found.coat, `${img.width}px blob`).toBeGreaterThanOrEqual(img.width === 16 ? 60 : 180)
    expect(found.eyes, `${img.width}px eyes`).toBeGreaterThanOrEqual(img.width === 16 ? 2 : 12)
  }
})

it('regenerates exactly the committed icon files', () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  mkdirSync(tmp, { recursive: true })
  const out = mkdtempSync(join(tmp, 'app-icon-gen-'))
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/gen-icon.mjs', import.meta.url)), out], { stdio: 'pipe' })
  const set = 'Engram.xcassets/AppIcon.appiconset/'
  const files = ['icon.png', 'icon.icns', 'icon.ico', ...readdirSync(new URL(`../build/${set}`, import.meta.url)).map(name => `${set}${name}`)]
  expect(readdirSync(join(out, set)).length).toBe(files.length - 3)
  for (const file of files) expect(readFileSync(join(out, file)).equals(readFileSync(new URL(`../build/${file}`, import.meta.url))), file).toBe(true)
})

it('rasterizes the supported SVG subset and refuses the rest', () => {
  const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">${inner}</svg>`
  const body = '<rect id="body" width="8" height="8" rx="0" fill="#000000"/>'
  const grad = '<defs><radialGradient id="g" cx="4" cy="4" r="4" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></radialGradient></defs>'
  const img = rasterize(svg(`${grad}${body}<circle cx="4" cy="4" r="3" fill="url(#g)"/>`), 8, 1) as Img
  expect([img.width, img.height, img.data.length]).toEqual([8, 8, 256])
  const t = Math.sqrt(0.5) / 4
  expect([...img.data.subarray(at(img, 4, 4), at(img, 4, 4) + 4)]).toEqual([Math.round(255 * (1 - t)), 0, Math.round(255 * t), 255])
  expect([...img.data.subarray(0, 4)]).toEqual([0, 0, 0, 255])
  const round = rasterize(svg('<rect id="body" width="8" height="8" rx="4" fill="#102030"/>'), 8, 1) as Img
  expect([...round.data.subarray(0, 4)]).toEqual([0, 0, 0, 0])
  expect([...round.data.subarray(at(round, 4, 4), at(round, 4, 4) + 4)]).toEqual([0x10, 0x20, 0x30, 255])
  const tri = rasterize(svg(`${body}<polygon points="0,0 8,0 0,8" fill="#ffffff"/>`), 8, 1) as Img
  expect([tri.data[at(tri, 1, 1)], tri.data[at(tri, 6, 6)]]).toEqual([255, 0])
  expect(() => rasterize(svg(`${body}<polygon points="0,0 8,0" fill="#ffffff"/>`))).toThrow('bad points on polygon')
  const drop = rasterize(svg(`${body}<path d="M4 0C6 2 8 4 8 6S6 8 4 8 0 8 0 6C0 4 2 2 4 0Z" fill="#ffffff"/>`), 8, 1) as Img
  expect([drop.data[at(drop, 4, 5)], drop.data[at(drop, 0, 0)]]).toEqual([255, 0])
  const tilted = rasterize(svg(`${body}<rect x="3" y="0" width="2" height="8" transform="rotate(90 4 4)" fill="#ffffff"/>`), 8, 1) as Img
  expect([tilted.data[at(tilted, 0, 4)], tilted.data[at(tilted, 4, 0)]]).toEqual([255, 0])
  expect(() => rasterize(svg(`${body}<path d="M0 0" fill="#ffffff"/>`))).toThrow('bad d on path')
  expect(() => rasterize(svg(`${body}<path d="M0 0A1 1 0 0 0 2 2Z" fill="#ffffff"/>`))).toThrow('unsupported path command A')
  expect(() => rasterize(svg(`${body}<rect width="2" height="2" transform="scale(2)" fill="#ffffff"/>`))).toThrow('unsupported transform on rect')
  expect(() => rasterize(svg(`${body}<circle cx="4" cy="4" r="2" fill="#ffffff" filter="url(#f)"/>`))).toThrow('unsupported attribute filter on circle')
  expect(() => rasterize(svg('<circle cx="4" cy="4" r="2" fill="#ffffff"/>'))).toThrow('<rect id="body">')
  expect(() => rasterize(svg(`${body}<circle cx="4" cy="4" r="2" fill="url(#missing)"/>`))).toThrow('unknown gradient missing')
  expect(() => rasterize(svg(`${body}<circle cx="4" cy="x" r="2" fill="#ffffff"/>`))).toThrow('bad cy')
  expect(() => rasterize('<svg viewBox="0 0 8 4"><rect id="body" width="8" height="4" fill="#000000"/></svg>')).toThrow('viewBox')
})
