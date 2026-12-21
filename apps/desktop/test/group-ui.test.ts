import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { ListRow, ListRows } from 'core'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomsList: async () => ({ people: [], chats: [] }) } }))
const { GroupFace, ListBody, PlusMenu } = await import('../src/renderer/src/list/ListWindow.js')
const { groupPick } = await import('../src/renderer/src/list/groupPick.js')
const { eventLine, lateReply, nameList } = await import('../src/renderer/src/lib/roomLines.js')
const { threadT } = await import('../src/renderer/src/lib/threadLang.js')

const row = (over: Partial<ListRow>): ListRow => ({ room: 'r', kind: 'bot', name: 'r', line: '', lang: 'ko', mine: false, unread: 0, working: false, ...over })
const mine = [row({ room: 'lead', name: 'Openus', primary: true }), row({ room: 'bom', name: '봄' }), row({ room: 'yeo', name: '여울' }), row({ room: 'gyeo', name: '겨울' }), row({ room: 'ga', name: '가을' })]
const render = (value: ListRows) => renderToStaticMarkup(createElement(ListBody, { rows: value, personName: '윤재', selected: null, onPick: () => undefined, onDetach: () => undefined, onSettings: () => undefined }))

it('the plus menu holds exactly a new bot, a new group and adding a friend, and nothing else', () => {
  const html = renderToStaticMarkup(createElement(PlusMenu, { onGroup: () => undefined, onBot: () => undefined, onFriend: () => undefined, onClose: () => undefined }))
  expect([...html.matchAll(/role="menuitem" data-testid="([^"]+)"/g)].map(match => match[1])).toEqual(['list-new-bot', 'list-new-group', 'list-add-friend'])
  expect(html).toContain('>Add friend</button>')
})

it('the list body holds no add-friend button, with or without friends, and only says how friends show up when there are none', () => {
  const alone = render({ people: [{ rows: mine }], chats: [] })
  expect(alone).toContain('data-testid="list-no-friends"')
  expect(alone).not.toContain('list-add-friend')
  const friendly = render({ people: [{ rows: mine }, { friend: 'f', owner: '누리', connected: true, rows: [row({ room: 'friend-f', kind: 'friend', name: '도토리', owner: '누리' })] }], chats: [] })
  expect(friendly).not.toContain('data-testid="list-no-friends"')
  expect(friendly).not.toContain('list-add-friend')
})

it('a group room sits in its own derived section between my bots and friends, with a fixed 2-up or 3-up face whose last slot counts the rest', () => {
  const group = row({ room: 'group-1', kind: 'group', name: '봄, 여울, 겨울, 가을', members: ['bom', 'yeo', 'gyeo', 'ga'], line: '내일 보자', from: '여울', at: new Date().toISOString() })
  const html = render({ people: [{ rows: mine }, { group: true, rows: [group] }, { friend: 'f', owner: '누리', connected: true, rows: [row({ room: 'friend-f', kind: 'friend', name: '도토리' })] }], chats: [] })
  expect(html.indexOf('list-section-mine')).toBeLessThan(html.indexOf('list-section-group'))
  expect(html.indexOf('list-section-group')).toBeLessThan(html.indexOf('list-section-friend'))
  expect(html).toContain('Groups')
  const stack = html.slice(html.indexOf('class="list-stack"'), html.indexOf('</span></span>', html.indexOf('list-stack-more')))
  expect(stack).toContain('data-slots="3"')
  expect(stack.match(/class="avatar"/g)?.length).toBe(2)
  expect(html).toContain('<span class="list-stack-more">+2</span>')
  const face = (members: string[], size: 20 | 40) => renderToStaticMarkup(createElement(GroupFace, { row: { ...group, members }, rows: new Map(mine.map(one => [one.room, one])), size }))
  const sized = (html: string) => [...html.matchAll(/data-size="(\d+)"/g)].map(m => m[1])
  expect(face(['bom', 'yeo'], 40)).toContain('data-slots="2"')
  expect(sized(face(['bom', 'yeo'], 40))).toEqual(['40', '20', '20'])
  expect(sized(face(['bom', 'yeo', 'gyeo'], 40))).toEqual(['40', '20', '20', '20'])
  const six = ['bom', 'yeo', 'gyeo', 'ga', 'na', 'da']
  expect(sized(face(six, 40))).toEqual(['40', '20', '20'])
  expect(face(six, 40)).toContain('<span class="list-stack-more">+4</span>')
  expect(sized(face(six, 20))).toEqual(['20', '12', '12', '12'])
  expect(face(six, 20)).not.toContain('list-stack-more')
  expect(html).toContain('여울: 내일 보자')
  expect(render({ people: [{ rows: mine }, { group: true, rows: [{ ...group, working: true, speaker: '겨울' }] }], chats: [] })).toContain('겨울 is writing')
})

it('the group sheet can make a room only with two to six bots, and a seventh pick changes nothing', () => {
  expect(groupPick.ready([])).toBe(false)
  expect(groupPick.ready(['a'])).toBe(false)
  for (let n = 2; n <= 6; n++) expect(groupPick.ready(Array.from({ length: n }, (_, at) => `b${at}`))).toBe(true)
  const six = ['a', 'b', 'c', 'd', 'e', 'f']
  expect(groupPick.toggle(six, 'g')).toBe(six)
  expect(groupPick.toggle(six, 'c')).toEqual(['a', 'b', 'd', 'e', 'f'])
  expect(groupPick.toggle(['a'], 'b')).toEqual(['a', 'b'])
})

it('a reply is marked as late only when the person wrote again after the message it answers', () => {
  const said = (over: Partial<BotMessage>): BotMessage => ({ role: 'assistant', text: '네', ...over })
  const thread: BotMessage[] = [
    { role: 'user', text: '@봄 @여울 우산 챙겼어?', turn: 't1' },
    said({ by: { id: 'bom', name: '봄' }, turn: 't1' }),
    { role: 'user', text: '그리고 점심은?', turn: 't2' },
    said({ by: { id: 'yeo', name: '여울' }, turn: 't1' }),
    said({ by: { id: 'bom', name: '봄' }, turn: 't2' }),
  ]
  expect(thread.map((_, at) => lateReply(thread, at))).toEqual([false, false, false, true, false])
  expect(lateReply([...thread.slice(0, 2), { role: 'user', text: '응', aside: true }, said({ by: { id: 'yeo', name: '여울' }, turn: 't1' })], 3)).toBe(false)
})

it('event lines and the next line read from stored data in the thread\'s language', () => {
  const ko = threadT('ko'), en = threadT('en')
  expect(eventLine({ kind: 'joined', who: { id: 'g', name: '겨울' } }, ko)).toBe('겨울 님이 들어왔어요.')
  expect(eventLine({ kind: 'left', who: { id: 'b', name: '봄' } }, ko)).toBe('봄 님이 나갔어요.')
  expect(eventLine({ kind: 'renamed', name: '주말 산책' }, ko)).toBe('방 이름이 주말 산책으로 바뀌었어요.')
  expect(eventLine({ kind: 'renamed', name: '등산' }, ko)).toBe('방 이름이 등산으로 바뀌었어요.')
  expect(eventLine({ kind: 'joined', who: { id: 'g', name: 'Mossy' } }, en)).toBe('Mossy joined.')
  expect(ko('group.next', { names: nameList(['yeo', 'gyeo', 'nobody'], new Map([['yeo', '여울'], ['gyeo', '겨울']])) })).toBe('다음: 여울, 겨울')
})
