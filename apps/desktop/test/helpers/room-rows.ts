import type { ListRows } from 'core'

export const rowsOf = (room: string): ListRows => ({
  people: [{ rows: [{ room, kind: room.startsWith('friend-') ? 'friend' : 'bot', name: 'Maple', line: '', lang: 'ko', mine: true, unread: 0, working: false }] }],
  chats: [],
})
