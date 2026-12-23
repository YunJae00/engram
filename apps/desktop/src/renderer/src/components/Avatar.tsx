import { useState, type CSSProperties } from 'react'
import { characterHue, isAvatarImage, isTint } from '../../../../../../packages/core/src/bot-fields.js'
import type { BotState } from '../../../shared/bot-state.js'

export const AVATAR_HUES = 8
export const MASCOT = 'mascot'
export const AVATAR_SHAPES = [
  'M50 12C73 12 88 27 88 50S73 88 50 88 12 73 12 50 27 12 50 12Z',
  'M50 6Q68 32 94 50 68 68 50 94 32 68 6 50 32 32 50 6Z',
  'M32 27H68C81 27 90 37 90 50S81 73 68 73H32C19 73 10 63 10 50S19 27 32 27Z',
  'M50 86C26 70 11 56 11 37 11 24 21 15 33 15 41 15 47 20 50 26 53 20 59 15 67 15 79 15 89 24 89 37 89 56 74 70 50 86Z',
  'M50 11 84 30V70L50 89 16 70V30Z',
  'M29 81C18 81 11 73 11 63 11 53 19 46 28 46 28 31 39 21 52 21 64 21 73 29 75 40 84 41 90 49 90 59 90 71 82 81 70 81Z',
  'M50 12C80 12 88 20 88 50S80 88 50 88 12 80 12 50 20 12 50 12Z',
  'M50 10C61 25 85 42 85 61 85 78 70 90 50 90S15 78 15 61C15 42 39 25 50 10Z',
  'M53 12C75 13 91 29 88 52 86 75 69 90 46 88 24 86 10 71 12 48 14 26 30 11 53 12Z',
  'M28 16H72C82 16 88 22 88 32V68C88 78 82 84 72 84H28C18 84 12 78 12 68V32C12 22 18 16 28 16Z',
] as const
const ROW = (y: number) => [[44, y], [50, y], [56, y]] as const
export const AVATAR_EYES: readonly (readonly (readonly [number, number])[])[] = [ROW(51), [[47, 48]], ROW(50), [[50, 48]], [[45, 50], [50, 50], [55, 50]], [[51, 58]], ROW(53), [[50, 58]], ROW(50), ROW(50)]
const mix = (seed: string, salt: number): number => {
  let sum = salt
  for (const char of seed) sum = (sum * 31 + char.codePointAt(0)!) % 9973
  return sum
}
export const avatarHue = (seed: string): number => mix(seed, 0) % AVATAR_HUES
export const avatarShape = (seed: string): number => mix(seed, 7) % AVATAR_SHAPES.length

const eye = (x: number, y: number) => <rect className="avatar-lid" x={x - 6} y={y - 11} width="12" height="22" rx="6" />
const face = (className: string | undefined, size: number | undefined, seed: string) => {
  const anchors = AVATAR_EYES[avatarShape(seed)]!
  const [x, y] = seed ? anchors[mix(seed, 13) % anchors.length]! : [50, 46]
  const art = { viewBox: '0 0 100 100', 'aria-hidden': true } as const
  return <span className={className ? `avatar-body ${className}` : 'avatar-body'} style={{ width: size, height: size, '--avatar-eye': `${x}% ${(10 * y + 44) / 10}%` } as CSSProperties} aria-hidden data-art>
    <span className="avatar-hop">
      <svg {...art}><path className="avatar-coat" d={AVATAR_SHAPES[avatarShape(seed)]} /><g className="avatar-bang"><rect x="44" y="24" width="12" height="34" rx="6" /><circle cx="50" cy="71" r="6.5" /></g></svg>
      <span className="avatar-look"><span className="avatar-gaze"><span className="avatar-scan"><svg className="avatar-eyes" {...art}>{eye(x - 10, y)}{eye(x + 10, y)}</svg></span></span></span>
    </span>
  </span>
}

export function avatarFace(avatar: unknown): { image: string; hue?: number } {
  const { image, tint, character } = (avatar ?? {}) as { image?: unknown; tint?: unknown; character?: unknown }
  const hue = isTint(tint) ? tint : characterHue(character)
  return isAvatarImage(image) ? { image } : hue === undefined ? { image: MASCOT } : { image: MASCOT, hue }
}

export function Avatar({ name, seed, image, hue, size, state = 'idle', away }: { name: string; seed: string; image?: string | undefined; hue?: number | undefined; size: 12 | 20 | 28 | 40 | 72; state?: BotState | undefined; away?: boolean | undefined }) {
  const [failed, setFailed] = useState<string>()
  const [was, setWas] = useState({ state, moved: false })
  if (was.state !== state) setWas({ state, moved: true })
  const shown = image === failed ? undefined : image
  const initial = [...name.trim()][0]?.toUpperCase()
  const drawn = shown === MASCOT || !(shown || initial)
  return <span className="avatar" data-face={drawn ? 'character' : shown ? 'picture' : 'initial'} data-size={size} data-hue={hue ?? avatarHue(seed)} data-state={state} data-away={away || undefined} data-motion={was.moved ? 'react' : undefined} data-beat={mix(seed, 3) % 12} aria-hidden>
    {drawn ? face(undefined, undefined, seed) : shown ? <img data-art src={shown} alt="" draggable={false} onError={() => setFailed(shown)} /> : <span className="avatar-initial">{initial}</span>}
  </span>
}

export const MentionChip = ({ one, text }: { one: { id: string; name: string; avatar?: unknown }; text: string }) => <span className="chat-mention" data-testid="mention-chip"><span className="chat-mention-at">@<Avatar name={one.name} seed={one.id} {...avatarFace(one.avatar)} size={20} /></span>{text.slice(1)}</span>

export const BotMark = ({ size }: { size: number }) => face('bot-mark', size, '')
