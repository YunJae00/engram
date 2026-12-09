import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { isAvatarImage } from 'core'

const state = vi.hoisted(() => ({ weight: 0.5, sizes: [] as number[], crops: [] as { width: number; height: number }[] }))
vi.mock('electron', () => {
  const ended = (bytes: Buffer) => bytes[0] === 0x89 ? bytes.subarray(-8, -4).toString('latin1') === 'IEND' : bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9
  const header = (bytes: Buffer) => {
    if (bytes[0] === 0x89) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    const at = bytes.indexOf(Buffer.from([0xff, 0xc0]))
    return at < 0 ? { width: 0, height: 0 } : { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) }
  }
  const image = (width: number, height: number, empty: boolean): object => ({
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    crop: (rect: { width: number; height: number }) => { state.crops.push({ width: rect.width, height: rect.height }); return image(rect.width, rect.height, empty) },
    resize: (size: { width: number; height: number }) => { state.sizes.push(size.width); return image(size.width, size.height, empty) },
    toJPEG: (quality: number) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(Math.round(width * height * quality / 100 * state.weight), width % 251), Buffer.from([0xff, 0xd9])]),
  })
  return { nativeImage: { createFromBuffer: (bytes: Buffer) => { const ok = ended(bytes); const { width, height } = ok ? header(bytes) : { width: 0, height: 0 }; return image(width, height, !ok) } } }
})
import { avatarPicture, pictureSize, repainted, SOURCE_SIDE } from '../src/main/avatar-image.js'

beforeEach(() => Object.assign(state, { weight: 0.5, sizes: [], crops: [] }))

const MARK = 'PLANTED-7f3c'
const png = (width: number, height: number, body = Buffer.alloc(32, 7)) => {
  const ihdr = Buffer.alloc(25)
  ihdr.writeUInt32BE(13, 0); ihdr.write('IHDR', 4, 'latin1'); ihdr.writeUInt32BE(width, 8); ihdr.writeUInt32BE(height, 12)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, body, Buffer.from([0, 0, 0, 0]), Buffer.from('IEND', 'latin1'), Buffer.alloc(4)])
}
const segment = (marker: number, body: Buffer) => { const head = Buffer.from([0xff, marker, 0, 0]); head.writeUInt16BE(body.length + 2, 2); return Buffer.concat([head, body]) }
const jpeg = (width: number, height: number, extra: Buffer[] = []) => {
  const frame = Buffer.from([8, 0, 0, 0, 0, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1])
  frame.writeUInt16BE(height, 1); frame.writeUInt16BE(width, 3)
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')), ...extra, segment(0xc0, frame), Buffer.alloc(64, 3), Buffer.from([0xff, 0xd9])])
}
const out = (made: ReturnType<typeof avatarPicture>) => 'image' in made ? Buffer.from(made.image.slice(made.image.indexOf(',') + 1), 'base64') : undefined

it('turns a PNG or a JPEG into one centred square JPEG of 128 pixels that fits the stored cap', () => {
  for (const source of [png(640, 480), jpeg(300, 900)]) {
    state.crops = []
    const made = avatarPicture(source)
    expect('image' in made && isAvatarImage(made.image)).toBe(true)
    expect(out(made)!.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
    expect(state.crops).toEqual([{ width: Math.min(...[pictureSize(source)!.width, pictureSize(source)!.height]), height: Math.min(pictureSize(source)!.width, pictureSize(source)!.height) }])
    expect(state.sizes[0]).toBe(128)
  }
})

it('lowers quality, then size, until the picture fits, and refuses one that never does', () => {
  state.weight = 2
  expect('image' in avatarPicture(png(200, 200))).toBe(true)
  expect(state.sizes.length).toBeGreaterThan(1)
  state.weight = 50
  expect(avatarPicture(png(200, 200))).toEqual({ refused: 'The picture could not be made small enough.' })
})

it('refuses everything that is not a readable PNG or JPEG within the caps, by its bytes and never by its name', () => {
  const notPicture = { refused: 'Only a PNG or JPEG picture can be used.' }
  for (const bytes of [
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" onload="${MARK}"/>`),
    Buffer.from(`<!doctype html><script>${MARK}</script>`),
    Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1'),
    Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1'), Buffer.alloc(32)]),
    Buffer.alloc(0),
    Buffer.from([0xff, 0xd8]),
  ]) expect(avatarPicture(bytes)).toEqual(notPicture)
  expect(avatarPicture(png(10_000, 10_000))).toEqual({ refused: `The picture must be at most ${SOURCE_SIDE} pixels on a side.` })
  expect(avatarPicture(jpeg(0, 50))).toMatchObject({ refused: expect.stringContaining('pixels') })
  expect(avatarPicture(Buffer.concat([png(64, 64), Buffer.alloc(5_000_001)]))).toEqual({ refused: 'The picture is over 5 MB.' })
  expect(avatarPicture(png(64, 64).subarray(0, 60))).toEqual({ refused: 'The picture could not be read.' })
  expect(avatarPicture(jpeg(64, 64).subarray(0, -2))).toEqual({ refused: 'The picture could not be read.' })
})

it('never carries anything from the source file into the stored picture: a script after a PNG header or markup in a JPEG comment is gone', () => {
  for (const source of [png(64, 64, Buffer.from(`<script>${MARK}</script>`)), jpeg(64, 64, [segment(0xfe, Buffer.from(`<svg onload="${MARK}">`)), segment(0xe1, Buffer.from(`Exif\0\0${MARK}`, 'latin1'))])]) {
    const made = avatarPicture(source)
    expect('image' in made).toBe(true)
    expect(out(made)!.includes(MARK)).toBe(false)
    expect((made as { image: string }).image).not.toContain(Buffer.from(MARK).toString('base64').slice(0, 8))
  }
})

it('never throws on random or damaged bytes, and always answers with a stored-shape picture or a refusal', () => {
  let seed = 7
  const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648
  const random = Array.from({ length: 200 }, () => Buffer.from(Array.from({ length: Math.floor(next() * 400) }, () => Math.floor(next() * 256))))
  const mutated = Array.from({ length: 200 }, (_, n) => {
    const bytes = Buffer.from(n % 2 ? png(32 + n, 40) : jpeg(40, 32 + n))
    for (let flips = 0; flips < 1 + n % 6; flips++) bytes[Math.floor(next() * bytes.length)] = Math.floor(next() * 256)
    return n % 3 ? bytes : bytes.subarray(0, Math.floor(next() * bytes.length))
  })
  for (const bytes of [...random, ...mutated]) {
    const made = avatarPicture(bytes)
    expect('image' in made ? isAvatarImage(made.image) : typeof made.refused).toBe('image' in made ? true : 'string')
  }
})

it('re-makes a friend\'s picture from its pixels and drops one that is not a stored-shape picture', () => {
  const sent = `data:image/png;base64,${png(80, 80, Buffer.from(MARK)).toString('base64')}`
  const kept = repainted(sent)
  expect(kept && isAvatarImage(kept.image)).toBe(true)
  expect(kept!.image).not.toBe(sent)
  expect(Buffer.from(kept!.image.split(',')[1]!, 'base64').includes(MARK)).toBe(false)
  for (const bad of ['data:image/svg+xml;base64,PHN2Zz4=', `data:image/png;base64,${Buffer.from('<html>').toString('base64')}`, 'https://example.com/a.png']) expect(repainted(bad)).toBeUndefined()
})

it('is the one place a picture becomes a stored avatar: no other product file builds a picture data address or puts an image into an avatar', () => {
  const ROOTS = [join(__dirname, '../src'), join(__dirname, '../../../packages/core/src')]
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : [])
  const all = ROOTS.flatMap(files).filter(file => !file.endsWith(join('main', 'avatar-image.ts')))
  const writes = all.filter(file => /\bavatar\b[^;\n]*\{\s*image\s*(?::(?!\s*string\b)|[,}])|avatar\.image\s*=[^=]/.test(readFileSync(file, 'utf8')))
  expect(writes.map(file => file.split('/src/').at(-1))).toEqual([])
  const built = all.filter(file => /`data:image\/[^`]*\$\{/.test(readFileSync(file, 'utf8'))).map(file => file.split('/src/').at(-1)).sort()
  expect(built).toEqual(['lib/appPreviewStream.ts', 'main/ipc.ts', 'main/native-layout.ts'])
})
