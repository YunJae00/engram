import type { ChatRequestDto } from '../shared/types.js'

export function botChatRequest(request: unknown): ChatRequestDto {
  const asked = request as Partial<ChatRequestDto> | null
  if (typeof asked?.botId !== 'string' || !asked.botId || typeof asked.message !== 'string') throw new Error('A chat request must name its bot.')
  const { turn, ...rest } = asked as ChatRequestDto
  return turn === undefined || (typeof turn === 'string' && /^[\w-]{1,64}$/.test(turn)) ? asked as ChatRequestDto : rest
}
