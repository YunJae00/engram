import { faultKey } from '../../../shared/fault.js'
import { en, t, type StringKey } from '../i18n.js'

export function apiErrorText(cause: unknown, otherwise: StringKey = 'fault.general'): string {
  const raw = cause instanceof Error ? cause.message : String(cause), key = faultKey(raw)
  if (key && key in en) return t(key as StringKey)
  console.warn(raw)
  return t(otherwise)
}
