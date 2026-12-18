export const FRIEND_ROOM = 'friend-'
export const isRoom = (id: string): boolean => id.startsWith(FRIEND_ROOM)
export const friendRoom = (friend: string, bot?: string): string => `${FRIEND_ROOM}${friend.slice(0, 16)}${bot ? `-${bot}` : ''}`

export const ROOM_STATES = ['waiting', 'queued', 'sent', 'not_delivered', 'declined', 'not_shared', 'rate', 'no_answer', 'blocked', 'removed', 'too_long', 'not_text', 'file_refused', 'hidden'] as const
export type RoomState = typeof ROOM_STATES[number]
export const stateTurn = (turn: { progress?: boolean | undefined; work?: readonly string[] | undefined; text: string }): RoomState | undefined => turn.progress && !turn.text && turn.work?.length === 1 && (ROOM_STATES as readonly string[]).includes(turn.work[0]!) ? turn.work[0] as RoomState : undefined

export type FriendAsk = 'asking' | 'waiting' | 'away' | 'refused' | 'answered'
interface AskTurn { role: string; text: string; turn?: string | undefined; progress?: boolean | undefined; work?: readonly string[] | undefined }

export function friendAsk(turns: readonly AskTurn[]): FriendAsk | undefined {
  const last = turns.at(-1)
  if (last && !last.turn && stateTurn(last)) return 'refused'
  const asked = turns.filter(turn => turn.role === 'user' && turn.turn).at(-1)
  if (!asked) return undefined
  const reply = turns.filter(turn => turn.role === 'assistant' && turn.turn === asked.turn).at(-1)
  const state = reply && stateTurn(reply)
  if (!reply || state === 'sent') return 'asking'
  if (!state) return 'answered'
  return state === 'waiting' ? 'waiting' : state === 'queued' ? 'away' : 'refused'
}
