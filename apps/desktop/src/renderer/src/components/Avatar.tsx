import { useState } from 'react'
import { isAvatarImage, isTint } from '../../../../../../packages/core/src/bot-fields.js'

export const AVATAR_HUES = 8
export const MASCOT = 'mascot'
const face = (className?: string, size?: number) => <svg className={className} width={size} height={size} viewBox="217 177 88 88" fill="currentColor" aria-hidden data-art>{['277.3,231.3 278.1,231.3 280.5,231.9 281.1,232.6 282.6,234.8 282.8,236.0 282.9,237.2 281.8,240.2 280.5,241.7 278.9,242.6 276.3,244.5 273.9,245.9 272.1,247.5 271.5,247.7 270.9,247.7 269.1,248.4 268.5,248.9 267.9,249.0 266.7,248.8 263.7,249.1 262.5,250.1 262.0,250.2 260.2,250.0 257.2,250.0 255.4,250.2 253.6,249.7 252.4,249.5 251.2,249.1 250.0,249.0 248.2,248.4 247.0,248.3 245.2,248.0 242.0,246.2 241.6,245.6 241.1,244.4 239.5,242.6 238.7,240.8 238.6,239.6 238.8,238.4 240.3,236.0 241.6,235.1 242.8,234.7 244.0,233.9 244.6,233.8 245.2,233.9 246.4,234.5 251.2,236.6 252.4,237.3 254.8,238.3 255.4,238.4 256.6,238.1 257.2,238.0 259.0,238.2 260.8,237.8 262.5,237.9 263.1,237.7 264.3,236.8 265.5,236.8 267.9,236.1 270.9,234.6 272.7,232.9 275.6,231.9 276.3,231.5', '274.0,191.2 275.1,191.1 276.3,191.2 277.5,191.8 278.7,192.0 279.8,193.0 281.1,194.8 281.9,196.6 282.0,197.2 282.0,201.4 280.7,203.7 280.2,204.3 278.1,206.4 277.5,206.9 276.3,207.3 275.1,208.1 274.2,207.9 273.3,207.2 271.5,207.0 271.3,206.7 270.5,205.5 269.1,204.3 268.6,203.7 267.9,202.0 267.8,201.4 268.0,200.2 267.8,197.8 267.9,197.2 269.0,196.0 269.7,194.6 270.9,193.6 271.5,192.9 272.9,191.8', '246.5,192.4 247.8,192.4 248.8,192.9 250.0,193.2 250.6,193.5 252.7,195.4 253.0,196.0 253.4,197.2 254.0,197.8 254.2,198.4 253.6,199.6 253.5,200.2 253.9,202.5 253.7,203.1 253.0,204.2 250.5,206.7 248.8,207.5 247.6,207.8 245.2,207.7 242.8,206.9 242.2,206.5 240.1,204.3 239.2,202.5 239.0,201.4 239.1,200.2 240.4,197.2 240.8,196.6 242.0,195.4 242.7,194.2 244.0,193.0 245.2,193.0'].map(points => <polygon key={points} points={points} />)}</svg>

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
  return <span className="avatar" data-face={shown === MASCOT || !(shown || initial) ? MASCOT : shown ? 'picture' : 'initial'} data-size={size} data-hue={shown ? hue : avatarHue(seed)} aria-hidden>
    {shown === MASCOT ? face() : shown ? <img data-art src={shown} alt="" draggable={false} onError={() => setFailed(shown)} /> : initial ?? face()}
  </span>
}

export const BotMark = ({ size }: { size: number }) => face('bot-mark', size)
