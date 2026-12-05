import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { SPEAK_RULE } from '../src/prompt.js'
import { judged, JUDGED, openRuleLines } from './rules.js'
import * as hire from '../src/team-hire-tools.js'
import { employeesAnswer, handBacks, MEMBER_RULE, memberPersona, settleMember, type DelegatedTask, type TeamMember } from '../src/index.js'

interface Handed { members: { role: string; state: string; result: string; sources?: string[] }[]; note: string }
const AT = '2026-11-17T00:00:00Z'
async function hired(helpers: readonly Pick<TeamMember, 'role' | 'brief' | 'result' | 'sources'>[]): Promise<Handed> {
  const members = helpers.map((from, i): TeamMember => {
    const m: TeamMember = { id: `m${i + 1}`, parentId: null, depth: 1, role: from.role, brief: from.brief, lookup: true, state: 'working', sessionKey: `s${i}`, hiredAt: '2026-11-17T00:00:00Z' }
    Object.assign(m, { state: 'done', result: from.result, ...(from.sources ? { sources: from.sources } : {}) })
    return m
  })
  const out = JSON.parse(handBacks(members)) as { reports: { who: string; state: string; result: string; sources?: string[] }[]; note: string }
  return { members: out.reports.map(({ who, ...rest }) => ({ role: who, ...rest })), note: out.note }
}

const r2 = JSON.parse(readFileSync(new URL('./fixtures/c10a-r2-helpers.json', import.meta.url), 'utf8')) as { members: TeamMember[] }

test('c10a R2 (c12b: every value stays, labeled) → k1: the stored helpers reach the lead with every word and page they reported, and the lead is told to keep each value and to name each page by its site', async () => {
  const out = await hired(r2.members)
  expect(out.members.map(m => m.result)).toEqual(r2.members.map(m => m.result))
  expect(out.members.map(m => m.sources)).toEqual(r2.members.map(m => m.sources))
  for (const figure of ['999달러', '187만원', '999유로', '199만 원']) expect(JSON.stringify(out.members)).toContain(figure)
  expect(out.note).toBeUndefined()
  expect(out.note).toBeUndefined()
  expect(out.note ?? '').not.toMatch(/drop|미발표/)
})

test('c10a R2 (c12b) → k1: a line naming any tier reaches the lead as the helper wrote it', async () => {
  const lines = ['프로 기준 249만 원부터', '미발표 (전작 서피스 11 139만 원)', '미발표, 예상 1,099달러, 플러스는 1,299달러']
  const helpers = lines.map((line, i) => ({ role: `노트북 ${i + 1}`, brief: `서피스 ${i + 12} 가격 조사`, result: `가격: ${line} — https://laptop.example.kr/p/${i}` }))
  const out = await hired(helpers)
  expect(out.members.map(m => m.result)).toEqual(helpers.map(h => h.result))
  expect(out.members.map(m => m.state)).toEqual(['done', 'done', 'done'])
})

test('c10a r2 (c12b: values of another model stay, labeled, and so does the page they came from) → k1: each helper\'s hand-back is its result, with every address it handed back', async () => {
  const helpers = [
    { role: '자전거', brief: '로드 자전거 에어 9 가격', items: [{ text: '가격: 에어 9 카본 모델 389만 원부터', sources: ['https://news.example.kr/air9-carbon'] }, { text: '에어 9 알루미늄은 179만 원부터예요', sources: ['https://shop.example.kr/item/41'] }] },
    { role: '텐트', brief: '돔 텐트 4 가격', items: [{ text: '돔 텐트 4 대형 모델이 64만 원이에요.', sources: ['https://blog.example.kr/tent/4'] }] },
  ]
  const members = helpers.map(({ role, brief, items }, i): TeamMember => {
    const m: TeamMember = { id: `m${i + 1}`, parentId: null, depth: 1, role, brief, lookup: true, state: 'working', sessionKey: `s${i}`, hiredAt: AT }
    settleMember(m, { answer: '', handBack: { items, status: 'done' } }, AT)
    return m
  })
  const out = (JSON.parse(handBacks(members)) as { reports: { result: string; sources?: string[] }[] }).reports
  expect(out.map(r => r.result)).toEqual(helpers.map(h => h.items.map(item => item.text).join('\n')))
  expect(out.map(r => r.sources)).toEqual(helpers.map(h => h.items.flatMap(item => item.sources)))
  expect(judged(MEMBER_RULE, memberPersona({ role: '자전거', lookup: true } as TeamMember))).toEqual(JUDGED)
})

test('c10a r2 → k1: no page is fetched to rename a link after the answer: and naming a source with its link is the writer\'s rule', () => {
  expect(Object.entries(hire).filter(([name, value]) => typeof value === 'function' && /link|cite|live|declared|page/i.test(name)).map(([name]) => name).sort()).toEqual(['isSearchPage'])
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  expect(openRuleLines().join('\n')).not.toContain('never a site name without its link')
})

test('c10a r3 (c12b: no page is dropped for being another model\'s) → k1: a teammate who cited several pages hands back each of them, and the lead is told to link what each backs', () => {
  const member = (role: string, brief: string, result: string): TeamMember => ({ id: role, parentId: null, depth: 1, role, brief, sessionKey: role, hiredAt: '2026-11-17T00:00:00Z', state: 'released', lookup: true, sources: ['https://search.naver.com/search.naver?query=y'], result })
  const oven = member('오븐', '미니 오븐 5 가격', '미니 오븐 5는 18만 원부터 — https://news.example.kr/oven5\n미니 오븐 5 스팀은 27만 원 — https://review.example.kr/oven-5-steam')
  const mixer = member('반죽기', '반죽기 8 가격', '반죽기 8 대용량 모델 96만 원 — https://blog.example.kr/mixer8-a\n반죽기 8 가정용은 58만 원 — https://blog.example.kr/mixer8-b')
  const out = JSON.parse(handBacks([oven, mixer])) as { reports: { who: string; result: string; sources: string[] }[]; note: string }
  expect(out.reports.map(r => [r.who, r.result])).toEqual([['오븐', oven.result], ['반죽기', mixer.result]])
  expect(out.reports[0]!.result).toMatch(/oven5[^]*oven-5-steam/)
  expect(out.reports[1]!.result).toMatch(/mixer8-a[^]*mixer8-b/)
  expect(out.reports.map(r => r.sources)).toEqual([oven.sources, mixer.sources])
  expect(out.note).toBeUndefined()
})

test('stack-10 (c10a r3; c12b) → k1: a tier bracket and the price it labels stay in the helper\'s line when its hand-back is settled, so the value says whose it is', () => {
  for (const cell of ['249만 원부터 (프로 기준)', '미발표 (예상 74만 원대), 118만 원부터 (대형 모델)', '86만 원 (스팀은 127만 원)', '31만 원 (접이식 기준) / 22만 원 (기본형)', '143만 원 (카본 기준)']) {
    const m: TeamMember = { id: 'h', parentId: null, depth: 1, role: '가격', brief: '캠핑 화로 3 가격 조사', sessionKey: 'h', hiredAt: AT, state: 'working', lookup: true }
    settleMember(m, { answer: '', handBack: { items: [{ text: `가격: ${cell}`, sources: ['https://camp.example.kr/fire3'] }], status: 'done' } }, AT)
    expect(m.result).toBe(`가격: ${cell}`)
    expect(m.data).toBeUndefined()
  }
})
test('stack-10 (c12b) → k1: a tier bracket that speaks about that tier stays beside the base figure in what the lead is handed', () => {
  for (const cell of ['47만 원부터 (대형은 아직 미정)', '47만 원부터 (대형 모델)']) {
    const m: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '보람', botId: 'bot-1', background: true, brief: '등산 배낭 9 가격 조사', sessionKey: 's', hiredAt: AT, state: 'done', lookup: true, result: `가격: ${cell}` }
    const task = { id: 't', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: AT, updatedAt: AT, approvals: [], log: [], team: { members: [m], hires: 1, maxHires: 8, maxDepth: 3, big: false } } as DelegatedTask
    expect((JSON.parse(employeesAnswer(task)!) as { reports: { result: string }[] }).reports[0]!.result).toBe(`가격: ${cell}`)
  }
})
