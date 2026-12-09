import { useState } from 'react'
import { Bot } from './Icon.js'

export const AVATAR_HUES = 8
export const MASCOT = new URL('../assets/avatar/mascot.svg', import.meta.url).href

export function avatarHue(seed: string): number {
  let sum = 0
  for (const char of seed) sum = (sum * 31 + char.codePointAt(0)!) % 9973
  return sum % AVATAR_HUES
}

export function avatarImage(avatar: unknown): string {
  const image = (avatar as { image?: unknown } | null | undefined)?.image
  return typeof image === 'string' && image.startsWith('data:image/') ? image : MASCOT
}

export function Avatar({ name, seed, image, size }: { name: string; seed: string; image?: string | undefined; size: 20 | 28 | 40 | 72 }) {
  const [failed, setFailed] = useState<string>()
  const shown = image === failed ? undefined : image
  const initial = [...name.trim()][0]?.toUpperCase()
  return <span className="avatar" data-size={size} data-hue={shown ? undefined : avatarHue(seed)} aria-hidden>
    {shown ? <img src={shown} alt="" draggable={false} onError={() => setFailed(shown)} /> : initial ?? <Bot size={Math.round(size / 2)} />}
  </span>
}
