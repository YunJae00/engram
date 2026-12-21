import { expect, it } from 'vitest'
import { lineOf, listRows, turnKey, type ListBot, type ListInput, type ListPal } from '../src/list-rows.js'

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
  const rows = listRows(input({ bots: [bot('lead', '2026-01-01', { primary: true, turns })], working: ['lead'], seen: { lead: [turnKey(turns[2]!)] } }))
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

it('a row whose last turn failed says so once the work has ended, and not after a later answer', () => {
  const asked = { role: 'user' as const, text: '주차장 요금표 찾아줘', at: '2026-12-09T03:00:00.000Z' }
  const broke = { role: 'assistant' as const, text: 'upstream closed', at: '2026-12-09T03:00:04.000Z', error: true }
  const row = (turns: ListBot['turns'], working: string[] = []) => listRows(input({ bots: [bot('lead', '2026-01-01', { turns })], working })).people[0]!.rows[0]!
  expect(row([asked, broke])).toMatchObject({ failed: true, line: '주차장 요금표 찾아줘', unread: 0 })
  expect(row([asked, broke], ['lead']).failed).toBeUndefined()
  expect(row([asked, broke, { role: 'assistant', text: '1시간에 2천 원이에요.', at: '2026-12-09T03:01:00.000Z' }]).failed).toBeUndefined()
})

it('a row carries how many items wait in its bot\'s inbox, and none when nothing waits', () => {
  const rows = listRows(input({ bots: [bot('lead', '2026-01-01', { primary: true }), bot('seoyeon', '2026-01-02'), bot('doyun', '2026-01-03')], working: ['seoyeon'], queued: { seoyeon: 2, doyun: 1 } })).people[0]!.rows
  expect(rows.map(one => [one.room, one.queued, one.working])).toEqual([['lead', undefined, false], ['seoyeon', 2, true], ['doyun', 1, false]])
  expect(listRows(input({ bots: [bot('lead', '2026-01-01')], queued: { lead: 0 } })).people[0]!.rows[0]!.queued).toBeUndefined()
})

it('a message that could not be read back marks its row as not answered until the mark is gone', () => {
  const said = { role: 'user' as const, text: '이 견적서 봐 줘', at: '2026-12-09T01:00:00.000Z' }
  const row = (turns: ListBot['turns'], working: string[] = []) => listRows(input({ bots: [bot('lead', '2026-01-01', { turns })], working })).people[0]!.rows[0]!
  expect(row([{ ...said, unresolved: true }]).failed).toBe(true)
  expect(row([{ ...said, unresolved: true }, { role: 'assistant', text: '다른 답', at: '2026-12-09T02:00:00.000Z' }]).failed).toBe(true)
  expect(row([{ ...said, unresolved: true }], ['lead']).failed).toBeUndefined()
  expect(row([said]).failed).toBeUndefined()
})

it('a working bot row carries the step it is on, and a bot that is not working carries none even if a step was left behind', () => {
  const rows = listRows(input({ bots: [bot('a', '2026-01-01'), bot('b', '2026-01-02'), bot('c', '2026-01-03')], working: ['a', 'c'], steps: { a: 'read_file: 영수증.pdf', b: 'search_web: 우산' } }))
  expect(rows.people[0]!.rows.map(one => [one.room, one.working, one.step])).toEqual([['a', true, 'read_file: 영수증.pdf'], ['b', false, undefined], ['c', true, undefined]])
})

it('a friend\'s bot row carries its state from what the link stored for the last question: asking, owner asked, away, refused, answered and unseen', () => {
  const botState = (row: { working: boolean; waiting?: true; failed?: true; unread: number }) => row.waiting ? 'waiting' : row.working ? 'thinking' : row.failed ? 'blocked' : row.unread ? 'done' : 'idle'
  const at = (n: number) => `2026-12-09T00:00:0${n}.000Z`
  const asked = { role: 'user' as const, text: '이번 주 회의 언제야?', at: at(1), turn: 'q1' }
  const state = (work: string, n = 2, turn: string | null = 'q1') => ({ role: 'assistant' as const, text: '', at: at(n), progress: true, work: [work], ...turn ? { turn } : {} })
  const answer = { role: 'assistant' as const, text: '목요일 3시예요.', at: at(3), turn: 'q1', by: { id: 'friend-1', name: '바다봇' } }
  const shown = (turns: ListInput['friends'][number]['turns'], connected = true, seen: Record<string, string[]> = {}) => {
    const row = listRows(input({ friends: [{ room: 'friend-1', friend: 'g', name: '바다봇', owner: '가온', connected, tells: true, turns }], seen })).people[1]!.rows[0]!
    return [botState(row), row.connected]
  }
  expect(shown([])).toEqual(['idle', true])
  expect(shown([asked])).toEqual(['thinking', true])
  expect(shown([asked, state('sent')])).toEqual(['thinking', true])
  expect(shown([asked, state('sent'), state('waiting', 3)])).toEqual(['waiting', true])
  expect(shown([asked, state('queued')], false)).toEqual(['idle', false])
  for (const refused of ['declined', 'not_delivered', 'rate', 'no_answer', 'file_refused']) expect(shown([asked, state(refused)]), refused).toEqual(['blocked', true])
  expect(shown([state('hidden', 1, null)])).toEqual(['blocked', true])
  expect(shown([asked, state('sent'), answer])).toEqual(['done', true])
  expect(shown([asked, state('sent'), answer], true, { 'friend-1': [turnKey(answer)] })).toEqual(['idle', true])
  expect(shown([asked, state('declined'), { ...asked, at: at(4), turn: 'q2' }])).toEqual(['thinking', true])
})
