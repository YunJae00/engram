import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { SPEAK_RULE } from '../src/prompt.js'
import { openRuleLines } from './rules.js'
import * as company from '../src/company-tools.js'
import { partOutcome } from '../src/company-tools.js'
import { continuationPrompt, type TeamMember } from '../src/delegated-tasks.js'
import { settleMember } from '../src/team-hire-tools.js'
import { readCard, type CardPart } from './result-card.js'

const run = JSON.parse(readFileSync(new URL('./fixtures/c10b-stack9-team.json', import.meta.url), 'utf8')) as Record<'it' | 'notion' | 'slack' | 'linear', { brief: string; result: string; sources: string[] }>
const member = (over: Partial<TeamMember>): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '', state: 'done', sessionKey: 'k', hiredAt: '2026-11-17T08:46:21Z', lookup: true, botId: 'b1', ...over })
const SEARCH = 'https://search.naver.com/search.naver?query=x'
const back = (members: TeamMember[]): CardPart[] => readCard(continuationPrompt({ id: 't', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: members.map(m => ({ ...m, background: true as const })), hires: members.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')).parts

test('c10b fix 1 → k1: a teammate cut off with no accepted hand-back is an unfinished part with no host text; a hand-back keeps every item, a search-page-only one included; nothing after the lead\'s answer checks or drops a line', () => {
  const jimin = member({ brief: run.it.brief, voice: '차분하고 또박또박', state: 'working' })
  settleMember(jimin, { answer: '' }, '2026-11-17T08:46:36Z')
  expect([jimin.state, jimin.unfinished, jimin.result, jimin.sources]).toEqual(['done', true, undefined, undefined])
  expect(partOutcome(jimin)).toBe('unfinished')
  expect(back([jimin])).toEqual([{ who: '지민', state: 'ended:no-result' }])
  expect(Object.entries(company).filter(([name, value]) => typeof value === 'function' && /report|answer|check|merge|written|kind|period/i.test(name)).map(([name]) => name).sort()).toEqual([])
  const items = [{ text: '12월 2일 소프트웨이브', sources: ['https://www.coex.co.kr/a'] }, { text: '12월 9일 데브 밋업', sources: [SEARCH] }]
  const listed = member({ brief: '다음 달 서울 IT 행사 일정 정리', state: 'working' })
  settleMember(listed, { answer: '', handBack: { items, status: 'done' } }, 'now')
  expect(listed.result).toBe('12월 2일 소프트웨이브\n12월 9일 데브 밋업')
  expect(listed.sources).toEqual(['https://www.coex.co.kr/a', SEARCH])
  expect(partOutcome(listed)).toBe('found')
})

const c3 = (): TeamMember[] => [
  member({ id: 'a', role: '지민', topic: '노션', brief: run.notion.brief, result: run.notion.result, sources: run.notion.sources }),
  member({ id: 'b', role: '서연', topic: '슬랙', brief: run.slack.brief, result: run.slack.result, sources: run.slack.sources, botId: 'b2' }),
  member({ id: 'c', role: '도윤', topic: '리니어', brief: run.linear.brief, result: run.linear.result, sources: run.linear.sources, botId: 'b3' }),
]

test('c10b fix 2 and 3 → k1: the three stored parts reach the lead in order, each with its own words, its latest day and its page; Korean lines and translated headlines are the writer\'s rule', () => {
  const out = back(c3())
  expect(out.map(r => [r.who, r.state])).toEqual([['지민', 'done'], ['서연', 'done'], ['도윤', 'done']])
  expect(out.map(r => r.result)).toEqual([run.notion.result, run.slack.result, run.linear.result])
  for (const [i, day] of ['2026년 10월 19일', '2026년 11월 9일', '11월 12일'].entries()) {
    expect(out[i]!.result).toContain(day)
    expect(out[i]!.result).toMatch(/https:\/\/\S+$/)
    expect(out[i]!.sources).toEqual(c3()[i]!.sources)
  }
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  expect(openRuleLines().join('\n')).not.toContain('A part still being worked on')
})

test('c10b r1 (Codex) → k1: a lone teammate\'s list reaches the lead with both links and every word, and the lead is told to put each source right after what it backs', () => {
  const result = '12월 6일 호밀빵 굽기 수업: sourdough starters for home bakers [동네빵집](https://bread.example.kr/class/6)\n12월 13일 케이크 장식 수업 [베이킹랩](https://lab.example.kr/cake/13)'
  const m = member({ brief: '다음 달 동네 제빵 수업 일정 정리', result, sources: ['https://bread.example.kr/class/6', 'https://lab.example.kr/cake/13'] })
  const out = back([m])
  expect(out).toHaveLength(1)
  expect(out[0]!.result).toBe(result)
  expect(out[0]!.result!.match(/\]\(https:\/\//g)).toHaveLength(2)
  expect(out[0]!.sources).toEqual(m.sources)
})

test('c10b r2 (Codex) → k1: a part with nothing new in the time asked is handed back in its own words, counted as that outcome from its state, and never shown as still working or finished with a find', () => {
  const quiet = member({ id: 'f', role: '하린', topic: '산악회', brief: '이번 주 산악회 새 공지 찾아줘', result: '이번 주엔 새 공지가 없었어요. 11월 3일 장비 점검 안내가 마지막이에요. https://club.example.kr/notice/3' })
  const busy = member({ id: 'g', role: '태오', topic: '걷기 모임', brief: '이번 주 걷기 모임 새 공지 찾아줘', state: 'working' })
  const empty = member({ id: 'h', role: '누리', topic: '자전거 모임', brief: '이번 주 자전거 모임 새 공지 찾아줘', data: { facts: [], nothing: {} }, result: '이번엔 새로 나온 게 없어요.' })
  expect([quiet, busy, empty].map(partOutcome)).toEqual(['found', 'working', 'nothing-in-period'])
  const out = back([quiet, busy, empty])
  expect(out.map(r => [r.part, r.who, r.state, r.result])).toEqual([[undefined, '하린', 'done', quiet.result], ['걷기 모임', '태오', 'working', undefined], [undefined, '누리', 'done', empty.result]])
  expect(out[0]!.result).toContain('11월 3일')
  expect(out[0]!.result).toContain('https://club.example.kr/notice/3')
})

