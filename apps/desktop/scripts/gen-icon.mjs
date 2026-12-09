import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodePng, resample } from './gen-engram-char-sizes.mjs'
import { rasterize } from './svg-raster.mjs'

const source = join(dirname(fileURLToPath(import.meta.url)), '..', 'build')
const dir = process.argv[2] ?? source
const master = (file) => rasterize(readFileSync(join(source, file), 'utf8'))
const regular = master('icon.svg')
const small = master('icon-small.svg')
const SMALL_MAX = 48

const renderIcon = (px) => resample(px <= SMALL_MAX ? small : regular, px).data

function encodeIco(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  const dirs = []
  const blobs = []
  let offset = 6 + entries.length * 16
  for (const { px, png } of entries) {
    const dir = Buffer.alloc(16)
    dir[0] = px >= 256 ? 0 : px
    dir[1] = px >= 256 ? 0 : px
    dir[2] = 0
    dir[3] = 0
    dir.writeUInt16LE(1, 4)
    dir.writeUInt16LE(32, 6)
    dir.writeUInt32LE(png.length, 8)
    dir.writeUInt32LE(offset, 12)
    dirs.push(dir)
    blobs.push(png)
    offset += png.length
  }
  return Buffer.concat([header, ...dirs, ...blobs])
}

const MAC_CANVAS = 1024
const MAC_BODY = 824

function padCanvas(rgba, srcPx, dstPx) {
  const out = Buffer.alloc(dstPx * dstPx * 4)
  const offset = Math.round((dstPx - srcPx) / 2)
  for (let y = 0; y < srcPx; y++) {
    rgba.copy(out, ((y + offset) * dstPx + offset) * 4, y * srcPx * 4, (y + 1) * srcPx * 4)
  }
  return out
}

const APPICON_SIZES = [16, 32, 128, 256, 512]
const icoSizes = [256, 128, 64, 48, 32, 24, 16]

const ICNS_PNG = { '128x128': 'ic07', '256x256': 'ic08', '512x512': 'ic09', '512x512@2x': 'ic10', '16x16@2x': 'ic11', '32x32@2x': 'ic12', '128x128@2x': 'ic13', '256x256@2x': 'ic14' }
const ICNS_ARGB = { '16x16': 'ic04', '32x32': 'ic05' }

function encodeArgb(rgba) {
  const parts = [Buffer.from('ARGB')]
  for (const channel of [3, 0, 1, 2]) {
    const plane = Buffer.from(rgba.filter((_, index) => index % 4 === channel))
    for (let at = 0; at < plane.length; at += 128) {
      const run = plane.subarray(at, at + 128)
      parts.push(Buffer.from([run.length - 1]), run)
    }
  }
  return Buffer.concat(parts)
}

function encodeIcns(entries) {
  const chunks = entries.flatMap(({ type, data }) => {
    const head = Buffer.alloc(8)
    head.write(type, 0, 'ascii')
    head.writeUInt32BE(data.length + 8, 4)
    return [head, data]
  })
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'ascii')
  head.writeUInt32BE(8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 4)
  return Buffer.concat([head, ...chunks])
}

const png512 = encodePng(512, renderIcon(512))
const ico = encodeIco(icoSizes.map((px) => ({ px, png: encodePng(px, renderIcon(px)) })))
const catalog = APPICON_SIZES.flatMap((size) => [1, 2].map((scale) => {
  const px = size * scale
  const body = Math.round((px * MAC_BODY) / MAC_CANVAS)
  const name = `${size}x${size}${scale === 2 ? '@2x' : ''}`
  const rgba = padCanvas(renderIcon(body), body, px)
  return { size, scale, name, file: `icon_${name}.png`, rgba, png: encodePng(px, rgba) }
}))
const icns = encodeIcns(catalog.map(({ name, rgba, png }) => (ICNS_ARGB[name] ? { type: ICNS_ARGB[name], data: encodeArgb(rgba) } : { type: ICNS_PNG[name], data: png })))

const set = join(dir, 'Engram.xcassets', 'AppIcon.appiconset')
mkdirSync(set, { recursive: true })
writeFileSync(join(dir, 'icon.png'), png512)
writeFileSync(join(dir, 'icon.icns'), icns)
writeFileSync(join(dir, 'icon.ico'), ico)
for (const { file, png } of catalog) writeFileSync(join(set, file), png)
const images = catalog.map(({ size, scale, file }) => ({ size: `${size}x${size}`, idiom: 'mac', filename: file, scale: `${scale}x` }))
writeFileSync(join(set, 'Contents.json'), JSON.stringify({ images, info: { version: 1, author: 'openus' } }, null, 2))
console.log(
  `icons written: icon.png (${png512.length} bytes) + icon.icns (${icns.length} bytes, ${MAC_BODY}/${MAC_CANVAS} grid) + icon.ico (${ico.length} bytes, ${icoSizes.join('/')}px) + ${set}`,
)
