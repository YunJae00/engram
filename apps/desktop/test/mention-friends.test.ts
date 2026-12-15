import { expect, it } from 'vitest'
import type { ListRows } from 'core'
import { mentionNotices, friendBotsOf, handleOf, mentionMatches, withHandles, withMention } from '../src/renderer/src/lib/mentionHelp.js'
import { tIn } from '../src/renderer/src/i18n.js'

const awayMentioned = (draft: string, list: Parameters<typeof mentionNotices>[1]) => mentionNotices(draft, list, false).away

const rows: ListRows = {
  people: [
    { rows: [{ room: 'b-mine', kind: 'bot', name: '도토리', line: '', lang: 'ko', mine: false, unread: 0, working: false }] },
    { friend: 'f1', owner: '여울', connected: true, rows: [{ room: 'friend-f1', kind: 'friend', name: '물결', line: '', lang: 'ko', mine: false, unread: 0, working: false, owner: '여울', connected: true }] },
    { friend: 'f2', owner: '산들', connected: false, rows: [{ room: 'friend-f2', kind: 'friend', name: '솔바람', line: '', lang: 'ko', mine: false, unread: 0, working: false, owner: '산들', connected: false }, { room: 'friend-f2-x', kind: 'friend', name: 'Tide Clerk', line: '', lang: 'en', mine: false, unread: 0, working: false, owner: '산들', connected: false }] },
  ],
  chats: [],
}

it('the @ list offers every bot a friend lets the person see, with its owner and whether it is on, and none of the person\'s own rows twice', () => {
  expect(friendBotsOf(rows)).toEqual([
    { id: 'friend-f1', name: '물결', owner: '여울', on: true },
    { id: 'friend-f2', name: '솔바람', owner: '산들', on: false },
    { id: 'friend-f2-x', name: 'Tide Clerk', owner: '산들', on: false },
  ])
  expect(friendBotsOf(null)).toEqual([])
})

it('the off notice shows only while a mention of an off friend bot is in the draft, not for an on one, a plain word or an address', () => {
  const roster = [{ id: 'b-mine', name: '도토리' }, ...friendBotsOf(rows)]
  expect(awayMentioned('@솔바람 다음 주 일정 비어 있어?', roster)?.name).toBe('솔바람')
  expect(awayMentioned('회의록 정리해서 @tide clerk 한테도 물어봐', roster)?.name).toBe('Tide Clerk')
  expect(awayMentioned('@물결 오늘 끝났어?', roster)).toBeUndefined()
  expect(awayMentioned('솔바람한테 물어봐', roster)).toBeUndefined()
  expect(awayMentioned('메일은 sol@솔바람.kr 로', roster)).toBeUndefined()
  expect(awayMentioned('@도토리 요약해 줘', roster)).toBeUndefined()
  expect(awayMentioned('', roster)).toBeUndefined()
})

it('a mention is read against every name in the room, so an off bot whose name starts an on bot\'s name never flags the on one', () => {
  const roster = [{ id: 'a', name: '하늘', on: false }, { id: 'b', name: '하늘빛', on: true }, { id: 'c', name: 'Echo', on: true }, { id: 'd', name: 'Ec', on: false }]
  expect(awayMentioned('@하늘빛 내일 회의 몇 시야?', roster)).toBeUndefined()
  expect(awayMentioned('@echo 이거 번역해 줘', roster)).toBeUndefined()
  expect(awayMentioned('@하늘 내일 회의 몇 시야?', roster)?.id).toBe('a')
  expect(awayMentioned('@하늘빛 그리고 @ec 도 봐줘', roster)?.id).toBe('d')
})

it('bots that share a name are each picked into the draft by a handle with their owner, so each choice stays its own and the off notice names the right one', () => {
  const roster = withHandles([{ id: 'mine', name: '책갈피' }, { id: 'x', name: '책갈피', owner: '나래', on: true }, { id: 'y', name: '책갈피', owner: '가온', on: false }, { id: 'z', name: '연필꽂이', owner: '가온', on: false }])
  const picked = mentionMatches(roster, '책갈').map(one => withMention('@책갈 내일 와?', 0, 3, handleOf(one)).text)
  expect(picked).toEqual(['@책갈피 내일 와?', '@책갈피 (나래) 내일 와?', '@책갈피 (가온) 내일 와?'])
  expect(new Set(picked).size).toBe(picked.length)
  expect(awayMentioned(picked[0]!, roster)).toBeUndefined()
  expect(awayMentioned(picked[1]!, roster)).toBeUndefined()
  expect(awayMentioned(picked[2]!, roster)?.id).toBe('y')
  expect(handleOf(roster[3]!)).toBe('연필꽂이')
})

it('every presence line has Korean words and no wiring word, and the notice names the bot', () => {
  for (const key of ['list.online', 'list.offline', 'room.friendOn', 'room.friendOff', 'room.friendSeen', 'room.friendAway', 'composer.mentionAway']) {
    expect(tIn('ko', key), key).toMatch(/[가-힣]/)
    expect(tIn('ko', key), key).not.toMatch(/연결/)
    expect(tIn('en', key), key).toMatch(/^[\x20-\x7e]+$/)
  }
  expect(tIn('ko', 'composer.mentionAway', { name: '솔바람' })).toBe('솔바람은 지금 꺼져 있어요. 켜지면 답할 거예요.')
  expect(tIn('ko', 'room.friendSeen', { time: '오후 3:20' })).toBe('마지막으로 켜진 때 오후 3:20')
})
