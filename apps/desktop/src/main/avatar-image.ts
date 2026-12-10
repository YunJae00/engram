import { nativeImage } from 'electron'
import { isAvatarImage } from 'core'

export const SOURCE_BYTES = 5_000_000, SOURCE_SIDE = 4_096, AVATAR_SIDE = 128
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])

export function pictureSize(bytes: Buffer): { width: number; height: number } | undefined {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG) && bytes.toString('latin1', 12, 16) === 'IHDR') return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined
  let at = 2
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return undefined
    const marker = bytes[at + 1]!
    if (marker === 0xff) { at += 1; continue }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue }
    if (SOF.has(marker)) return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) }
    if (marker === 0xd9 || marker === 0xda) return undefined
    at += 2 + bytes.readUInt16BE(at + 2)
  }
  return undefined
}

export function avatarPicture(bytes: Buffer): { image: string } | { refused: string } {
  if (bytes.length > SOURCE_BYTES) return { refused: 'The picture is over 5 MB.' }
  const size = pictureSize(bytes)
  if (!size) return { refused: 'Only a PNG or JPEG picture can be used.' }
  if (!size.width || !size.height || size.width > SOURCE_SIDE || size.height > SOURCE_SIDE) return { refused: `The picture must be at most ${SOURCE_SIDE} pixels on a side.` }
  const source = nativeImage.createFromBuffer(bytes)
  const { width, height } = source.getSize()
  if (source.isEmpty() || !width || !height) return { refused: 'The picture could not be read.' }
  const side = Math.min(width, height)
  const square = source.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
  for (const edge of [AVATAR_SIDE, 96, 64]) {
    const small = square.resize({ width: edge, height: edge, quality: 'best' })
    for (let quality = 85; quality >= 25; quality -= 15) {
      const image = `data:image/jpeg;base64,${small.toJPEG(quality).toString('base64')}`
      if (isAvatarImage(image)) return { image }
    }
  }
  return { refused: 'The picture could not be made small enough.' }
}

export function repainted(address: string): { image: string } | undefined {
  const made = isAvatarImage(address) ? avatarPicture(Buffer.from(address.slice(address.indexOf(',') + 1), 'base64')) : undefined
  return made && 'image' in made ? made : undefined
}
