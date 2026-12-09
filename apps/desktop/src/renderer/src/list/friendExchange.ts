import type { InviteReason } from 'core'
import type { FriendCodeDto, FriendSheetDto } from '../../../shared/types.js'
import type { StringKey } from '../i18n.js'

export type FriendExchange = { added?: string; reply?: FriendCodeDto; refused?: InviteReason }

export function heard(data: FriendExchange, message: FriendSheetDto | null): FriendExchange {
  if (!message) return data
  if ('added' in message) return { ...data, added: message.added }
  if ('code' in message) return { ...data, reply: message, refused: undefined }
  return { ...data, refused: message.refused }
}

export function exchangeView(data: FriendExchange, replyOver = false): 'added' | 'reply' | 'input' {
  return data.added ? 'added' : data.reply && !replyOver ? 'reply' : 'input'
}

export const refusalKey = (reason: InviteReason): StringKey => `friendSheet.refused.${reason}`

export const elided = (code: string): string => code.length > 12 ? `${code.slice(0, 7)}…${code.slice(-4)}` : code
