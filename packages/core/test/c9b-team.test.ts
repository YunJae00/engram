import { beforeEach, expect, test, vi } from 'vitest'
import { employeesAnswer, handBacks, handedFrom, handoffBrief, topicOf } from '../src/company-tools.js'
import type { DelegatedTask, TeamMember } from '../src/delegated-tasks.js'
import { MEMBER_RULE, memberPersona, settleMember } from '../src/team-hire-tools.js'
import { judged, JUDGED } from './rules.js'

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-17T03:00:00Z') }) })

const member = (over: Partial<TeamMember>): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: '서연', brief: '이번 주 슬랙 신기능 조사', state: 'done', sessionKey: 'k', hiredAt: '2026-11-17T02:59:00Z', lookup: true, botId: 'b1', ...over })

interface Back { reports: { who: string; part?: string; state: string; result: string; sources?: string[] }[]; note: string }
const back = (text: string | undefined): Back => JSON.parse(text!) as Back
const AT = '2026-11-17T03:00:00.000Z'

test('c9 fix 1 → k1: a part handed back with nothing is told as nothing, a found part reaches the lead as handed back, and not describing the search is the teammate\'s rule', () => {
  const found = member({ id: 'm1', role: '지민', topic: '노션', brief: '이번 주 노션 신기능 조사', state: 'working' })
  settleMember(found, { answer: '', handBack: { items: [{ text: '노션은 11월 12일에 회의 메모 정리 기능을 냈어요.', sources: ['https://www.notion.com/releases'] }], status: 'done' } }, AT)
  const none = member({ id: 'm2', role: '서연', topic: '슬랙', state: 'working' })
  settleMember(none, { answer: '', handBack: { items: [], status: 'nothing' } }, AT)
  expect([found.handBack!.status, none.handBack!.status]).toEqual(['done', 'nothing'])
  const out = back(handBacks([found, none]))
  expect(out.reports.map(r => [r.who, r.part, r.result, r.sources])).toEqual([['지민', '노션', '노션은 11월 12일에 회의 메모 정리 기능을 냈어요.', ['https://www.notion.com/releases']], ['서연', '슬랙', '', undefined]])
  expect(judged(MEMBER_RULE, memberPersona({ role: 'r', lookup: true } as TeamMember))).toEqual(JUDGED)
})

const TRAIL_FIND = '다음 달 북한산 둘레길 걷기 행사는 세 번 열려요.\n\n- 12월 5일(토): 우이령길 아침 걷기, 우이동 입구 — https://trail.example.kr/walk/1205\n- 12월 12일(토): 솔밭길 가족 걷기, 솔밭공원 — https://trail.example.kr/walk/1212\n- 12월 19일(토): 해넘이 걷기, 정릉 탐방소 — https://park.example.kr/sunset'
const TRAIL_COPY = '12월 5일 아침, 우이령길에서 같이 걸어요\n솔밭길 가족 걷기, 12월 12일에 아이 손 잡고 오세요\n올해 마지막 해넘이는 12월 19일 정릉에서'
const giver = (voice?: string): TeamMember => member({ role: '지민', lookup: true, brief: '다음 달 북한산 둘레길 걷기 모임 날짜 모으기', title: '다음 달 북한산 둘레길 걷기 모임 날짜 모으기', topic: topicOf('다음 달 북한산 둘레길 걷기 모임 날짜 모으기'), background: true, result: TRAIL_FIND, ...(voice ? { voice } : {}), then: { botId: 'b2', who: '서연', brief: '안내 글 세 줄 짓기' } })
const taker = (voice?: string): TeamMember => member({ id: 'm2', botId: 'b2', role: '서연', ...(voice ? { voice } : {}), lookup: true, background: true, brief: handoffBrief('안내 글 세 줄 짓기', '지민', TRAIL_FIND, '다음 달 북한산 둘레길 걷기 모임 날짜 모으기'), title: '안내 글 세 줄 짓기', result: TRAIL_COPY })
const job = (members: TeamMember[]): DelegatedTask => ({ id: 't', goal: '둘레길 행사 찾아서 문구 써줘', botId: 'lead', state: 'waiting', turns: 1, createdAt: AT, updatedAt: AT, approvals: [], log: [], team: { members, hires: members.length, maxHires: 8, maxDepth: 3, big: false } })

test('c9 fix 2/3 → k1: a find and the copy made from it both reach the lead as written, the copy\'s brief holds the find, and which one is the deliverable is the lead\'s rule', () => {
  const out = back(employeesAnswer(job([giver(), taker()])))
  expect(out.reports.map(r => [r.who, r.result])).toEqual([['지민', TRAIL_FIND], ['서연', TRAIL_COPY]])
  expect(out.reports[1]!.result.split('\n')).toHaveLength(3)
  for (const address of ['https://trail.example.kr/walk/1205', 'https://trail.example.kr/walk/1212', 'https://park.example.kr/sunset']) expect(out.reports[0]!.result).toContain(address)
  expect(handedFrom(taker().brief)).toMatchObject({ brief: '안내 글 세 줄 짓기', from: '지민', result: TRAIL_FIND })
  expect(out.note).toBeUndefined()
  expect(out.note).toBeUndefined()
})

test('c9 fix 2 → k1: a handed-over part\'s hand-back is kept whole, its own closing line included: the host removes no sentence, and the part runs as a teammate under the hand-back rule', () => {
  const find = '이번 주말 설악산은 토요일 새벽 영하 4도, 낮 3도에 바람이 약하대요. https://www.weather.go.kr/w/b'
  const brief = handoffBrief('주말 산행 안내 글 한 편 지어줘', '지민', find, '이번 주말 설악산 날씨 찾기')
  const text = '낮 3도에 바람도 약한 토요일, 울산바위까지 천천히 올라요\n지민이가 찾아준 날씨는 기상청에서 본 거예요.'
  const park = member({ role: '서연', lookup: true, background: true, brief, state: 'working' })
  settleMember(park, { answer: '', handBack: { items: [{ text, sources: ['https://www.weather.go.kr/w/b'] }], status: 'done' } }, AT)
  expect(park.result).toBe(text)
  expect(park.data).toBeUndefined()
  expect(back(handBacks([park])).reports[0]!.result).toBe(text)
  expect(memberPersona(park).rule).toBe(MEMBER_RULE)
})

test('c9b r2 finding 2 → k1: a teammate\'s stored voice changes nothing in what the lead is handed: the same words, pages and note for every voice', () => {
  const plain = employeesAnswer(job([giver(), taker()]))!
  for (const voice of ['차분하고 또박또박', '밝고 시원시원하게', '담백하고 짧게', '사투리로']) expect(employeesAnswer(job([giver(voice), taker(voice)]))).toBe(plain)
  expect(plain).not.toContain('차분하고')
  expect(back(plain).reports.map(r => r.result)).toEqual([TRAIL_FIND, TRAIL_COPY])
  expect(Object.keys(back(plain).reports[0]!).sort()).toEqual(['part', 'result', 'state', 'who'])
})

test('c9b r3 → k1: a teammate\'s answer is settled to the same result whatever its stored voice, so the lead writes from the teammate\'s own words', () => {
  const answer = '12월 5일에 우이령길 아침 걷기가 열려요.'
  const results = ['밝고 시원시원하게', '담백하고 짧게', '차분하고 또박또박'].map(voice => {
    const m = member({ role: '서연', voice, brief: '북한산 둘레길 걷기 모임 날짜 모으기', lookup: true, state: 'working' })
    settleMember(m, { answer: '', handBack: { items: [{ text: answer, sources: ['https://trail.example.kr/walk/1205'] }], status: 'done' } }, AT)
    return [m.result, m.review?.ok, back(handBacks([m])).reports[0]!.result]
  })
  for (const one of results) expect(one).toEqual([answer, true, answer])
})
