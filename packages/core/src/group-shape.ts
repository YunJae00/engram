export const GROUP_ROOM = 'group-'
export const GROUP_MIN = 2
export const GROUP_MAX = 6
export const isGroupRoom = (id: string): boolean => id.startsWith(GROUP_ROOM)
