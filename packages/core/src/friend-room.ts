export const FRIEND_ROOM = 'friend-'
export const isRoom = (id: string): boolean => id.startsWith(FRIEND_ROOM)
export const friendRoom = (friend: string, bot?: string): string => `${FRIEND_ROOM}${friend.slice(0, 16)}${bot ? `-${bot}` : ''}`
