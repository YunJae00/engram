import { useState } from 'react'
import { isAvatarImage, isTint } from '../../../../../../packages/core/src/bot-fields.js'

export const AVATAR_HUES = 8
export const MASCOT = new URL('../assets/avatar/mascot.svg', import.meta.url).href

export function avatarHue(seed: string): number {
  let sum = 0
  for (const char of seed) sum = (sum * 31 + char.codePointAt(0)!) % 9973
  return sum % AVATAR_HUES
}

export function avatarFace(avatar: unknown): { image: string; hue?: number } {
  const { image, tint } = (avatar ?? {}) as { image?: unknown; tint?: unknown }
  return isAvatarImage(image) ? { image } : isTint(tint) ? { image: MASCOT, hue: tint } : { image: MASCOT }
}

export function Avatar({ name, seed, image, hue, size }: { name: string; seed: string; image?: string | undefined; hue?: number | undefined; size: 20 | 28 | 40 | 72 }) {
  const [failed, setFailed] = useState<string>()
  const shown = image === failed ? undefined : image
  const initial = [...name.trim()][0]?.toUpperCase()
  return <span className="avatar" data-size={size} data-hue={shown ? hue : avatarHue(seed)} aria-hidden>
    {shown ? <img src={shown} alt="" draggable={false} onError={() => setFailed(shown)} /> : initial ?? <img src={MASCOT} alt="" draggable={false} />}
  </span>
}

export function MascotMark({ size }: { size: number }) {
  return <img className="mascot-mark" src={MASCOT} width={size} height={size} alt="" draggable={false} aria-hidden />
}
