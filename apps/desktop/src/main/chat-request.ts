import type { ChatRequestDto } from '../shared/types.js'

export const turnId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,64}$/.test(value)

export function botChatRequest(request: unknown): ChatRequestDto {
  const asked = request as Partial<ChatRequestDto> | null
  if (typeof asked?.botId !== 'string' || !asked.botId || typeof asked.message !== 'string') throw new Error('A chat request must name its bot.')
  const { turn, re, ...rest } = asked as ChatRequestDto
  if ((turn === undefined || turnId(turn)) && (re === undefined || turnId(re))) return asked as ChatRequestDto
  return { ...rest, ...(turnId(turn) ? { turn } : {}), ...(turnId(re) ? { re } : {}) }
}
