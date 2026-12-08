import type { ListRow } from 'core'
import { BotAvatar, useAvatarTheme } from '../components/BotAvatar.js'

export const FACE_HUES = 8

export function faceHue(name: string): number {
  let sum = 0
  for (const char of name) sum = (sum * 31 + char.codePointAt(0)!) % 9973
  return sum % FACE_HUES
}

export function Face({ name, size, row }: { name: string; size: 32 | 40 | 64; row?: Pick<ListRow, 'room' | 'kind' | 'avatar' | 'primary'> }) {
  const theme = useAvatarTheme()
  if (row?.kind === 'bot' || row?.avatar) return <span className="face face-bot" data-size={size} aria-hidden><BotAvatar id={row.room} override={row.avatar} size={size === 40 ? 48 : size} state="idle" theme={theme} /></span>
  return <span className="face" data-size={size} data-hue={faceHue(name)} aria-hidden>{[...name.trim()][0] ?? ''}</span>
}
