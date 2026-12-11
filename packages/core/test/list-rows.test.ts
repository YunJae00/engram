import { expect, it } from 'vitest'
import { formatAsk } from '../src/ask.js'
import { readTurn } from '../src/bots.js'
import { lineOf, listRows, turnKey, waitingOnPerson, type ListBot, type ListInput, type ListPal, type ListTurn } from '../src/list-rows.js'

const since = '2026-12-08T00:00:00.000Z'
const bot = (id: string, createdAt: string, extra: Partial<ListBot> = {}): ListBot => ({ id, name: id, createdAt, turns: [], ...extra })
const circleOf = (friends: ListInput['friends']): ListPal[] => [...new Set(friends.map(one => one.friend))].map(friend => ({ friend, owner: friends.find(one => one.friend === friend)!.owner, connected: friends.some(one => one.friend === friend && one.connected) }))
const input = (over: Partial<ListInput>): ListInput => ({ bots: [], friends: [], circle: circleOf(over.friends ?? []), working: [], seen: {}, since, ...over })

it('with only the lead there is one section, the lead row, and no chats', () => {
  const rows = listRows(input({ bots: [bot('lead', '2026-01-01', { primary: true })] }))
  expect(rows.people).toHaveLength(1)
  expect(rows.people[0]!.owner).toBeUndefined()
  expect(rows.people[0]!.rows.map(one => [one.room, one.kind, one.primary, one.line, one.unread, one.working])).toEqual([['lead', 'bot', true, '', 0, false]])
  expect(rows.chats).toEqual([])
})

it('puts my bots first with the lead on top and teammates in hiring order, then one section per friend', () => {
  const rows = listRows(input({
    bots: [bot('b', '2026-03-01'), bot('lead', '2026-05-01', { primary: true }), bot('a', '2026-02-01')],
    friends: [
      { room: 'friend-2', friend: 'h', name: '하늘봇', owner: '하람', connected: false, tells: true, turns: [] },
      { room: 'friend-1', friend: 'g', name: '바다봇', owner: '가온', connected: true, tells: true, turns: [] },
      { room: 'friend-3', friend: 'h', name: '숲봇', owner: '하람', connected: true, tells: false, avatar: { character: 'orb-blue' } as never, turns: [] },
    ],
  }))
  expect(rows.people.map(section => section.owner)).toEqual([undefined, '가온', '하람'])
  expect(rows.people[0]!.rows.map(one => one.room)).toEqual(['lead', 'a', 'b'])
  expect(rows.people[2]).toMatchObject({ friend: 'h', owner: '하람', connected: true })
  expect(rows.people[2]!.rows.map(one => [one.room, one.kind, one.owner, one.tells])).toEqual([['friend-2', 'friend', '하람', true], ['friend-3', 'friend', '하람', false]])
  expect(rows.people[2]!.rows[1]!.avatar).toEqual({ character: 'orb-blue' })
})

it('a friend who lets the person see none of their bots still has a section, empty, so every friend is counted', () => {
  const rows = listRows(input({
    circle: [{ friend: 'q', owner: '누리', connected: true }, { friend: 'r', owner: '다솜', connected: false }],
    friends: [{ room: 'friend-9', friend: 'r', name: '별', owner: '다솜', connected: false, tells: true, turns: [] }],
  }))
  expect(rows.people.slice(1).map(section => [section.owner, section.connected, section.rows.map(one => one.name)])).toEqual([['누리', true, []], ['다솜', false, ['별']]])
  expect(rows.chats).toEqual([])
})

it('two friends with the same name are two sections, one per friend', () => {
  const rows = listRows(input({ friends: [
    { room: 'friend-1', friend: 'x', name: '봄', owner: '하람', connected: true, tells: true, turns: [] },
    { room: 'friend-2', friend: 'y', name: '여름', owner: '하람', connected: false, tells: true, turns: [] },
  ] }))
  expect(rows.people.slice(1).map(section => [section.friend, section.rows.map(one => one.name)])).toEqual([['x', ['봄']], ['y', ['여름']]])
})

it('a row carries the last said line, its time, who said it, unread replies since the room was seen, and live work', () => {
  const turns = [
    { role: 'user' as const, text: '강릉 바다 물때 봐줘', at: '2026-12-08T01:00:00.000Z' },
    { role: 'assistant' as const, text: '지금 확인할게요.', at: '2026-12-08T01:00:01.000Z' },
    { role: 'assistant' as const, text: '', at: '2026-12-08T01:00:02.000Z', progress: true },
    { role: 'assistant' as const, text: '**부산**은 지금 [맑아요](https://weather.example)\n\n| 도시 | 날씨 |', at: '2026-12-08T01:00:09.000Z' },
  ]
  const rows = listRows(input({ bots: [bot('lead', '2026-01-01', { primary: true, turns })], working: ['lead'], seen: { lead: turnKey(turns[2]!) } }))
  expect(rows.people[0]!.rows[0]).toMatchObject({ line: '부산은 지금 맑아요', at: '2026-12-08T01:00:09.000Z', mine: false, unread: 1, working: true })
  const unseen = listRows(input({ bots: [bot('lead', '2026-01-01', { turns })] }))
  expect(unseen.people[0]!.rows[0]!.unread).toBe(2)
  const before = listRows(input({ bots: [bot('lead', '2026-01-01', { turns })], since: '2026-12-09T00:00:00.000Z' }))
  expect(before.people[0]!.rows[0]!.unread).toBe(0)
})

it('lists every bot once even when the store repeats or hides one, and the chats tab is newest first', () => {
  const said = (at: string) => [{ role: 'assistant' as const, text: at, at }]
  const rows = listRows(input({
    bots: [bot('lead', '2026-01-01', { primary: true, turns: said('2026-12-01') }), bot('x', '2026-01-02', { turns: said('2026-12-05') }), bot('x', '2026-01-02'), bot('quiet', '2026-01-03')],
    friends: [{ room: 'friend-1', friend: 'g', name: '바다봇', owner: '가온', connected: true, tells: true, turns: said('2026-12-03') }],
  }))
  expect(rows.people[0]!.rows.map(one => one.room)).toEqual(['lead', 'x', 'quiet'])
  expect(rows.chats.map(one => one.room)).toEqual(['x', 'friend-1', 'lead'])
})

it('keeps a many-bot list in order and whole', () => {
  const many = Array.from({ length: 40 }, (_, i) => bot(`t${String(i).padStart(2, '0')}`, `2026-02-${String(i % 28 + 1).padStart(2, '0')}T${String(i).padStart(2, '0')}:00`))
  const rows = listRows(input({ bots: [...many, bot('lead', '2026-12-01', { primary: true })] }))
  expect(rows.people[0]!.rows).toHaveLength(41)
  expect(rows.people[0]!.rows[0]!.room).toBe('lead')
  const order = rows.people[0]!.rows.slice(1).map(one => many.find(b => b.id === one.room)!.createdAt)
  expect(order).toEqual([...order].sort())
})

it('reads one plain line out of a formatted reply and caps it', () => {
  expect(lineOf('\n\n## 제목\n본문')).toBe('제목')
  expect(lineOf('- 첫째\n- 둘째')).toBe('첫째')
  expect(lineOf('가'.repeat(300))).toHaveLength(120)
})

it('a working row carries the sentence the bot said last, interim ones included, and a row at rest does not', () => {
  const turns = [
    { role: 'user' as const, text: '이번 달 전기 요금 얼마 나왔는지 봐줘', at: '2026-12-09T02:00:00.000Z' },
    { role: 'assistant' as const, text: '고지서부터 열어 볼게요.', at: '2026-12-09T02:00:01.000Z' },
    { role: 'assistant' as const, text: '**지난달** 것과 같이 보는 중이에요.\n둘째 줄', at: '2026-12-09T02:00:05.000Z', progress: true },
  ]
  const busy = listRows(input({ bots: [bot('lead', '2026-01-01', { turns })], working: ['lead'] })).people[0]!.rows[0]!
  expect(busy).toMatchObject({ working: true, saying: '지난달 것과 같이 보는 중이에요.', line: '고지서부터 열어 볼게요.' })
  const rest = listRows(input({ bots: [bot('lead', '2026-01-01', { turns })] })).people[0]!.rows[0]!
  expect(rest.saying).toBeUndefined()
  const asked = listRows(input({ bots: [bot('lead', '2026-01-01', { turns: turns.slice(0, 1) })], working: ['lead'] })).people[0]!.rows[0]!
  expect(asked.saying).toBeUndefined()
})

it('a room is waiting on the person for an open question, an unanswered approval, a waiting part or an open gate card, and not once that one is resolved', () => {
  const ask: ListTurn[] = [{ role: 'user', text: '보내줘', at: '2026-12-09T04:00:00.000Z' }, { role: 'assistant', text: '언제 받으실래요?', at: '2026-12-09T04:00:01.000Z', options: ['오전', '오후'] }]
  const answered: ListTurn[] = [...ask, { role: 'user', text: '오후', at: '2026-12-09T04:00:02.000Z' }]
  const row = (turns: ListTurn[], waits?: ListInput['waits']) => listRows(input({ bots: [bot('lead', '2026-01-01', { turns })], waits })).people[0]!.rows[0]!
  expect(waitingOnPerson(ask)).toBe(true)
  expect(row(ask).needsPerson).toBe(true)
  expect(waitingOnPerson(answered)).toBe(false)
  expect(row(answered).needsPerson).toBeUndefined()
  expect(waitingOnPerson([], { approvals: [{}] })).toBe(true)
  expect(row([], { lead: { approvals: [{}] } }).needsPerson).toBe(true)
  expect(waitingOnPerson([], { approvals: [{ answer: 'approve' }] })).toBe(false)
  expect(row([], { lead: { approvals: [{ answer: 'approve' }] } }).needsPerson).toBeUndefined()
  expect(waitingOnPerson([], { parts: [{ state: 'waiting' }] })).toBe(true)
  expect(row([], { lead: { parts: [{ state: 'waiting' }] } }).needsPerson).toBe(true)
  expect(waitingOnPerson([], { parts: [{ state: 'done' }] })).toBe(false)
  expect(row([], { lead: { parts: [{ state: 'done' }] } }).needsPerson).toBeUndefined()
  expect(waitingOnPerson([], { gate: true })).toBe(true)
  expect(row([], { lead: { gate: true } }).needsPerson).toBe(true)
  expect(waitingOnPerson([], { gate: false })).toBe(false)
  expect(waitingOnPerson([{ role: 'assistant', text: '끝', at: '2026-12-09T04:00:03.000Z' }])).toBe(false)
})

it('a typed question with no offered answers waits on the person too, whether it was stored with the question mark or written as the ask block', () => {
  const open: ListTurn[] = [{ role: 'user', text: '창고 재고 맞춰줘', at: '2026-12-10T02:00:00.000Z' }, { role: 'assistant', text: '어느 창고 기준으로 맞출까요?', at: '2026-12-10T02:00:01.000Z', question: true }]
  expect(waitingOnPerson(open)).toBe(true)
  expect(listRows(input({ bots: [bot('lead', '2026-01-01', { turns: open })] })).people[0]!.rows[0]!.needsPerson).toBe(true)
  expect(waitingOnPerson([...open, { role: 'user', text: '2창고', at: '2026-12-10T02:00:02.000Z' }])).toBe(false)
  const block = readTurn({ role: 'assistant', text: formatAsk('받는 분 성함이 뭐예요?', []), at: '2026-12-10T02:00:03.000Z' })
  expect(block.question).toBe(true)
  expect(waitingOnPerson([block])).toBe(true)
  expect(readTurn({ role: 'assistant', text: '재고 맞췄어요.', at: '2026-12-10T02:00:04.000Z' }).question).toBeUndefined()
})

it('a row whose last turn failed says so once the work has ended, and not after a later answer', () => {
  const asked = { role: 'user' as const, text: '주차장 요금표 찾아줘', at: '2026-12-09T03:00:00.000Z' }
  const broke = { role: 'assistant' as const, text: 'upstream closed', at: '2026-12-09T03:00:04.000Z', error: true }
  const row = (turns: ListBot['turns'], working: string[] = []) => listRows(input({ bots: [bot('lead', '2026-01-01', { turns })], working })).people[0]!.rows[0]!
  expect(row([asked, broke])).toMatchObject({ failed: true, line: '주차장 요금표 찾아줘', unread: 0 })
  expect(row([asked, broke], ['lead']).failed).toBeUndefined()
  expect(row([asked, broke, { role: 'assistant', text: '1시간에 2천 원이에요.', at: '2026-12-09T03:01:00.000Z' }]).failed).toBeUndefined()
})
