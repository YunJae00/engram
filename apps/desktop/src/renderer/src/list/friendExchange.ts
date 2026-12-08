import type { FriendSheetDto } from '../../../shared/types.js'

export type FriendExchange = { added?: string; reply?: { link: string; qr: string }; refused?: boolean }

export function heard(data: FriendExchange, message: FriendSheetDto | null): FriendExchange {
  if (!message) return data
  if ('added' in message) return { ...data, added: message.added }
  if ('link' in message) return { ...data, reply: message, refused: false }
  return { ...data, refused: true }
}

export function exchangeView(data: FriendExchange): 'added' | 'reply' | 'input' {
  return data.added ? 'added' : data.reply ? 'reply' : 'input'
}
