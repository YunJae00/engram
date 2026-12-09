import { Bot } from './Icon.js'

export const AVATAR_HUES = 8

export function avatarHue(seed: string): number {
  let sum = 0
  for (const char of seed) sum = (sum * 31 + char.codePointAt(0)!) % 9973
  return sum % AVATAR_HUES
}

export function avatarImage(avatar: unknown): string | undefined {
  const image = (avatar as { image?: unknown } | null | undefined)?.image
  return typeof image === 'string' && image.startsWith('data:image/') ? image : undefined
}

export function Avatar({ name, seed, image, size }: { name: string; seed: string; image?: string | undefined; size: 20 | 28 | 40 | 72 }) {
  const initial = [...name.trim()][0]?.toUpperCase()
  return <span className="avatar" data-size={size} data-hue={image ? undefined : avatarHue(seed)} aria-hidden>
    {image ? <img src={image} alt="" draggable={false} /> : initial ?? <Bot size={Math.round(size / 2)} />}
  </span>
}
