import type { BotAvatar, BotPatch } from './bots.js'
import { characterIndex, isCharacterId } from './bot-character.js'

export const AVATAR_RANGES = { body: 5, face: 5, accessory: 8, palette: 7 } as const
export const TINTS = ['peach', 'amber', 'green', 'teal', 'blue', 'violet', 'lilac', 'rose'] as const
export const AVATAR_IMAGE_CHARS = 8_200
const AVATAR_IMAGE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/

export const isAvatarImage = (value: unknown): value is string => typeof value === 'string' && value.length <= AVATAR_IMAGE_CHARS && AVATAR_IMAGE.test(value)
export const isTint = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < TINTS.length
export const characterHue = (value: unknown): number | undefined => isCharacterId(value) ? characterIndex(value) : undefined

export const BOT_LABEL_CHARS = 40
export const BOT_NAME_CHARS = 40
export const botNameKey = (name: string): string => name.trim().normalize('NFC').toLowerCase()
export const cleanName = (value: unknown): string => typeof value === 'string' ? [...value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, BOT_NAME_CHARS).join('').trim() : ''
const NOTIFY = ['all', 'attention', 'off']
const PATCH_KEYS = new Set(['name', 'purpose', 'avatar', 'label', 'primary', 'hidden', 'notify', 'skills', 'templateId'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

export function isBotAvatar(value: unknown): value is BotAvatar {
  if (!isRecord(value)) return false
  if (hasExactKeys(value, ['image'])) return isAvatarImage(value.image)
  if (hasExactKeys(value, ['tint'])) return isTint(value.tint)
  if (hasExactKeys(value, ['character'])) return isCharacterId(value.character)
  const parts = Object.keys(AVATAR_RANGES) as (keyof typeof AVATAR_RANGES)[]
  return hasExactKeys(value, parts) && parts.every(part => {
    const n = value[part]
    return Number.isInteger(n) && (n as number) >= 0 && (n as number) <= AVATAR_RANGES[part]
  })
}

export function isStringList(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i) || typeof value[i] !== 'string') return false
  return true
}

export function botPatchError(copy: BotPatch): string | undefined {
  if (!isRecord(copy)) return 'a bot change must be an object'
  for (const key of Object.keys(copy)) if (!PATCH_KEYS.has(key)) return `${key} cannot be changed`
  if (Object.hasOwn(copy, '__proto__')) return '__proto__ cannot be changed'
  const has = (key: keyof BotPatch) => Object.hasOwn(copy, key)
  const optional = (key: keyof BotPatch, ok: (value: unknown) => boolean) => !has(key) || copy[key] === undefined || ok(copy[key])
  if (has('name') && !cleanName(copy.name)) return 'a bot needs a name'
  if (has('purpose') && typeof copy.purpose !== 'string') return 'purpose must be text'
  if (!optional('avatar', isBotAvatar)) return 'avatar must be one of the 8 orbs, a legacy character, body 0-5, face 0-5, accessory 0-8, palette 0-7, a tint 0-7, or a JPEG or PNG picture'
  if (!optional('label', v => typeof v === 'string' && Array.from(v).length <= BOT_LABEL_CHARS)) return `a label is at most ${BOT_LABEL_CHARS} characters`
  if (has('primary') && copy.primary !== undefined && typeof copy.primary !== 'boolean') return 'primary must be true or false'
  if (!optional('hidden', v => v === true)) return 'hidden must be true'
  if (!optional('notify', v => NOTIFY.includes(v as string))) return 'notify must be all, attention or off'
  if (!optional('skills', isStringList)) return 'skills must be a list of text'
  if (!optional('templateId', v => typeof v === 'string')) return 'templateId must be text'
  return undefined
}
