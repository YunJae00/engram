export const FRIEND_ROOM = 'friend-'
export const isRoom = (id: string): boolean => id.startsWith(FRIEND_ROOM)
export const ROOM_STATES = ['waiting', 'queued', 'sent', 'not_delivered', 'declined', 'not_shared', 'rate', 'no_answer', 'blocked', 'removed', 'too_long', 'not_text', 'file_refused', 'hidden'] as const
export type RoomState = typeof ROOM_STATES[number]
export const stateTurn = (turn: { progress?: boolean; work?: string[]; text: string }): RoomState | undefined => turn.progress && !turn.text && turn.work?.length === 1 && (ROOM_STATES as readonly string[]).includes(turn.work[0]!) ? turn.work[0] as RoomState : undefined
