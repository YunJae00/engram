import { expect, it } from 'vitest'
import { judged, JUDGED } from './rules.js'
import * as hire from '../src/team-hire-tools.js'
import { continuationPrompt, MEMBER_RULE, memberPersona, settleMember, type TeamMember } from '../src/index.js'
import { readCard, type CardPart } from './result-card.js'

const helper = (role: string, brief: string, result: string, sources: string[] = ['https://search.naver.com/search.naver?query=x']): TeamMember =>
  ({ id: role, parentId: null, depth: 1, role, brief, sessionKey: role, hiredAt: '2026-11-18T00:00:00Z', state: 'released', lookup: true, sources, result })
const report = (members: TeamMember[]): string => continuationPrompt({ id: 't', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: members.map(m => ({ ...m, background: true as const })), hires: members.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')

it('c12b: a helper\'s rule has no tier ban and no fixed "미발표" frame; values are labeled by what and whose they are', () => {
  for (const brief of ['모토로라 레이저 70의 가격과 출시일 조사', '낫싱 폰 4의 가격과 출시일 조사']) {
    const rule = memberPersona(helper('h', brief, '')).rule
    expect(rule).toBe(MEMBER_RULE)
    expect(rule).not.toMatch(/프로, 울트라, 플러스|another tier|base model unless|not even in a bracket/)
    expect(rule).not.toMatch(/"미발표[,( ]/)
    expect(judged(MEMBER_RULE, rule)).toEqual(JUDGED)
    expect(rule).not.toMatch(/\p{Script=Hangul}/u)
  }
  expect(Object.keys(hire)).not.toEqual(expect.arrayContaining(['priorPriceQuery']))
  expect(Object.keys(hire)).not.toEqual(expect.arrayContaining(['sourceName']))
  const back = report([helper('h', '낫싱 폰 4의 가격', '가격: 미발표, 전작 79만 원')])
  expect(readCard(back).parts[0]!.result).toBe('가격: 미발표, 전작 79만 원')
  expect(back).not.toMatch(/same tier|another tier|"미발표 \(/)
})

async function hired(helpers: readonly Pick<TeamMember, 'role' | 'brief' | 'result' | 'sources'>[], answered = false): Promise<{ members: CardPart[]; prompt: string }> {
  const members = helpers.map((from, i): TeamMember => {
    const m: TeamMember = { id: `m${i + 1}`, parentId: null, depth: 1, role: from.role, brief: from.brief, lookup: true, state: 'working', sessionKey: `s${i}`, hiredAt: '2026-11-17T00:00:00Z' }
    if (answered) settleMember(m, { answer: '', handBack: { items: [{ text: from.result!, sources: from.sources ?? [] }], status: 'done' } }, '2026-11-17T00:00:00Z')
    else Object.assign(m, { state: 'done', result: from.result, ...(from.sources ? { sources: from.sources } : {}) })
    return m
  })
  const prompt = report(members)
  return { members: readCard(prompt).parts, prompt }
}

it('c12b → k1: the lead is handed every value its helpers reported, labeled, for an unreleased base model beside a released upper model and for a released phone, each in its own words', async () => {
  const fold = helper('폴드', '갤럭시 Z 폴드 8의 가격과 출시일 조사', '기본형은 아직 미발표예요. 울트라는 지난달 출시됐어요.\n가격: 울트라 출시가 289만 원부터 (https://news.example.kr/fold8-ultra)\n출시일: 기본형 2027년 7월 예상 (https://news.example.kr/fold8)')
  const razr = helper('레이저', '모토로라 레이저 70의 가격과 출시일 조사', '가격: 출시가 129만 원 (https://moto.example.com/razr70)\n출시일: 2026년 6월 5일 (https://moto.example.com/razr70)')
  const out = await hired([fold, razr])
  expect(out.members.map(m => [m.who, m.result])).toEqual([['unnamed helper', fold.result], ['unnamed helper', razr.result]])
  const handed = JSON.stringify(out.members)
  for (const figure of ['289만 원', '2027년 7월', '129만 원', '2026년 6월 5일', 'https://news.example.kr/fold8-ultra', 'https://moto.example.com/razr70']) expect(handed).toContain(figure)
})

it('c12b → k1: no host step checks a page or marks a value: a page that no longer opens stays in the helper\'s result and sources exactly as it wrote them', async () => {
  const kettle = helper('주전자', '전기 주전자 3 가격 조사', '가격: 예상 6만 원 (https://gone.example/kettle3)', ['https://gone.example/kettle3'])
  const toaster = helper('토스터', '토스터 7 가격 조사', '가격: 출시가 9만 원 (https://gone.example/toaster7)\n가격: 출시가 9만 원이에요 (https://toast.example/7)', ['https://gone.example/toaster7', 'https://toast.example/7'])
  const out = await hired([kettle, toaster])
  expect(out.members.map(m => [m.result, m.sources])).toEqual([[kettle.result, kettle.sources], [toaster.result, toaster.sources]])
  expect(out.prompt).not.toMatch(/no live source/)
  expect(Object.entries(hire).filter(([name, value]) => typeof value === 'function' && /link|cite|live|declared|page/i.test(name)).map(([name]) => name).sort()).toEqual(['isSearchPage'])
})
