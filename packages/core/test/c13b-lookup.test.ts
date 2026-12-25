import { describe, expect, it } from 'vitest'
import { judged, JUDGED } from './rules.js'
import type { AgentTool } from '../src/agent-loop.js'
import { ANSWER_NOW, runBot } from '../src/agent-session.js'
import { assignTool, type AssignHost } from '../src/company-tools.js'
import { continuationPrompt, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { createBot } from '../src/bots.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot, peerEnds } from './helpers.js'
import type { Engine, EngineCwd, ToolSessionJob, ToolSessionResult } from '../src/engine/types.js'
import { handBackTool, keepSources, MEMBER_RULE, memberLifecycle, memberPersona, skipWalls } from '../src/team-hire-tools.js'
import { unwrapped } from './outside-text.js'
import { readCard, type CardPart } from './result-card.js'

const page = (query: string, rows: string[]): string => [`results for "${query}" at https://search.naver.com/search.naver?where=news&query=x:`, 'Results, each as title — its own address — what it says — its date.', 'They asked for 4: list the 4 rows that are what they asked for.', ...rows, '', '이 페이지의 다른 글자들: 바이오 벤처투자 역대 최대, 정부 바이오 육성 계획'].join('\n')
const BIO = '요즘 국내 바이오 스타트업 투자 소식 4개'
const bio = [
  '- 셀젠바이오, 시리즈B 250억 원 유치 — https://a.example/1 — 세포치료 — 11월 14일',
  '- 정부, 2030년까지 바이오 스타트업 100곳 육성 계획 — https://b.example/2 — 계획 — 11월 13일',
  '- 올해 바이오 벤처투자 1조 2천억 원, 역대 최대 — https://c.example/3 — 통계 — 11월 12일',
  '- 셀젠바이오, 250억 원 시리즈B 마무리 — https://d.example/4 — 같은 투자 — 11월 14일',
  '- 뉴로핏랩, 프리A 60억 원 유치 — https://e.example/5 — 뇌질환 — 11월 11일',
  '- 오믹스원, 시리즈A 120억 원 투자 유치 — https://f.example/6 — 진단 — 11월 10일',
  '- 바이오노드, 80억 원 투자 유치 — https://g.example/7 — 신약 — 11월 9일',
]
function search(outs: string[]): AgentTool & { queries: string[] } {
  const queries: string[] = []
  return { queries, name: 'search_web', effect: 'read', description: '', argsSchema: {}, run: async args => { queries.push(String(args['query'])); return outs.shift() ?? '' } }
}
const card = (members: TeamMember[]): CardPart[] => readCard(continuationPrompt({ id: 't', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: 'now', updatedAt: 'now', approvals: [], log: [], team: { members: members.map(m => ({ ...m, background: true as const })), hires: members.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')).parts
interface Move { tool: string; args: Record<string, unknown>; after?: () => void }
interface Looked { got: string[]; answer: string; jobs: ToolSessionJob[]; sources: string[] }
async function looked(ask: string, tools: AgentTool[], moves: Move[], draft: string, finishNow?: AbortSignal): Promise<Looked> {
  const got: string[] = [], jobs: ToolSessionJob[] = [], sources = new Set<string>()
  const engine = {
    id: 'mock', detect: async () => ({ installed: true, loggedIn: true }),
    run: async function* () { yield { type: 'result', text: '' } },
    runTools: async (job: ToolSessionJob): Promise<ToolSessionResult> => {
      jobs.push(job)
      for (const move of moves) { const out = await job.tools.find(tool => tool.name === move.tool)!.run(move.args); got.push(unwrapped(typeof out === 'string' ? out : out.text)); move.after?.() }
      return { answer: draft }
    },
  } as unknown as Engine
  const boxed = tools.map(tool => keepSources(skipWalls(tool), sources))
  const result = await runBot({ engine, workdir: 'C:/tmp' as EngineCwd, tools: boxed }, ask, { guided: false, lookup: true, ...(finishNow ? { finishNow } : {}) })
  return { got, answer: result.answer, jobs, sources: [...sources] }
}
const FIRST = '바이오 벤처 자금 유치'

describe('c13b: a counted lookup reaches the model as the search returned it, and the model writes', () => {
  it('7 rows for 4 asked: every row reaches the writer with the search\'s own count line, and no judge call is made', async () => {
    const found = page(FIRST, bio), draft = '투자 소식 네 건 찾았어요.'
    const out = await looked(BIO, [search([found])], [{ tool: 'search_web', args: { query: FIRST } }], draft)
    expect(out.got).toEqual([found])
    expect(out.got[0]).toContain('They asked for 4: list the 4 rows that are what they asked for.')
    expect(out.jobs).toHaveLength(1)
    expect(out.answer).toBe(draft)
    expect(out.sources).toEqual(['https://search.naver.com/search.naver?where=news&query=x'])
  })

  it('a short list with no time left: no further search runs, and the model is told plainly to hand back what it has; no host line is made for the person', async () => {
    const two = [bio[0]!, bio[1]!, bio[4]!], found = page(FIRST, two)
    const s = search([found, page('바이오 벤처 시리즈 투자', bio)])
    const finish = new AbortController()
    const draft = '세 건까지 찾았어요.'
    const out = await looked(BIO, [s], [{ tool: 'search_web', args: { query: FIRST }, after: () => finish.abort() }, { tool: 'search_web', args: { query: '바이오 벤처 시리즈 투자' } }], draft, finish.signal)
    expect(s.queries).toEqual([FIRST])
    expect(out.got).toEqual([found, ANSWER_NOW])
    expect(out.answer).toBe(draft)
    expect(out.answer).not.toMatch(/딱 맞는|개 중/)
  })

  it('a second search is the model\'s own call and runs only until the part is told to finish; its rows come back whole beside the first ones', async () => {
    const two = [bio[0]!, bio[1]!, bio[4]!]
    const more = ['- 셀젠바이오 250억 투자 유치 후속 보도 — https://h.example/8 — x — 11월 15일', '- 지노믹스허브, 시리즈B 300억 원 — https://i.example/9 — x — 11월 15일']
    const run = async (finish?: AbortController, late = false) => {
      const s = search([page(FIRST, two), page('바이오 벤처 시리즈 투자', more)])
      const out = await looked(BIO, [s], [{ tool: 'search_web', args: { query: FIRST }, after: () => { if (late) finish?.abort() } }, { tool: 'search_web', args: { query: '바이오 벤처 시리즈 투자' } }], 'x', finish?.signal)
      return { queries: s.queries, got: out.got }
    }
    const early = await run(new AbortController())
    expect(early.queries).toEqual([FIRST, '바이오 벤처 시리즈 투자'])
    expect(early.got).toEqual([page(FIRST, two), page('바이오 벤처 시리즈 투자', more)])
    const late = await run(new AbortController(), true)
    expect(late.queries).toEqual([FIRST])
    expect(late.got).toEqual([page(FIRST, two), ANSWER_NOW])
    expect(late.got.join('\n')).not.toContain('https://i.example/9')
    expect((await run()).queries).toEqual([FIRST, '바이오 벤처 시리즈 투자'])
    expect(judged(MEMBER_RULE, memberPersona({ role: 'r', lookup: true } as TeamMember))).toEqual(JUDGED)
  })

  it('L1-L4-shaped single lookups: no judge call, every row in the search\'s order, and each row\'s page there for the hand-back', async () => {
    for (const ask of ['내일 대전 날씨 어때?', '지금 엔화 환율 얼마야?', '삼성전자 오늘 주가 알려줘', '맥북 에어 15인치 가격 알려줘']) {
      const one = page('x', ['- 결과 하나 — https://a.example/1 — x — 11월 14일', '- 결과 둘 — https://dead.example/2 — x — 11월 14일', '- 결과 셋 — https://c.example/3 — x — 11월 14일'])
      const out = await looked(ask, [search([one])], [{ tool: 'search_web', args: { query: 'x' } }], 'x')
      expect(out.jobs, ask).toHaveLength(1)
      expect(out.got, ask).toEqual([one])
      expect(out.got[0]!.split('\n').filter(line => line.startsWith('- ')).map(line => / — (https?:\S+)/.exec(line)![1]), ask).toEqual(['https://a.example/1', 'https://dead.example/2', 'https://c.example/3'])
    }
  })
})

describe('c13b: a helper\'s cited page reaches the lead as it wrote it', () => {
  const ASK = '갤럭시 Z 폴드8, 아이패드 미니 8 가격 비교'
  const helper = (id: string, brief: string, result: string, sources: string[]): TeamMember => ({ id, parentId: null, depth: 1, role: id, brief, lookup: true, state: 'done', sessionKey: `s-${id}`, hiredAt: 'now', result, sources })
  it('a dead article stays in the helper\'s result where it wrote it: no host step swaps it for another page or marks the value', () => {
    const fold = helper('m1', '갤럭시 Z 폴드8의 가격', '가격: 239만 원 — https://news-a.example/fold8\n폴드8 가격 239만 원부터 사전예약 — https://shop-b.example/fold8', ['https://search.naver.com/search.naver?query=fold8', 'https://news-a.example/fold8'])
    const mini = helper('m2', '아이패드 미니 8의 가격', '가격: 89만 원 — https://news-c.example/mini8', ['https://search.naver.com/search.naver?query=mini8'])
    const handed = card([fold, mini])
    expect(handed.map(one => [one.who, one.state, one.result])).toEqual([['helper 1', 'done', fold.result], ['helper 2', 'done', mini.result]])
    expect(handed.map(one => one.sources)).toEqual([fold.sources, mini.sources])
    expect(JSON.stringify(handed)).toMatch(/news-a\.example[^]*news-c\.example/)
  })

  it('through hand_back: the record and what the lead reads are the items as handed back, every address kept; the name of the asked thing is no figure', async () => {
    const task: DelegatedTask = { id: 't1', goal: ASK, botId: 'b1', state: 'running', turns: 1, createdAt: 'now', updatedAt: 'now', approvals: [], log: [], team: { members: [], hires: 0, maxHires: 6, maxDepth: 2, big: false } }
    const fold = memberLifecycle.create(task, null, { role: '폴드8', brief: '갤럭시 Z 폴드8 512GB의 가격', lookup: true }, 'now')
    const items = [{ text: '폴드8 512GB 가격: 239만 원', sources: ['https://gone.example/a'] }, { text: '폴드8 512GB 출시일 8월', sources: ['https://live.example/b'] }]
    let kept: Parameters<Parameters<typeof handBackTool>[2]>[0] | undefined
    expect(JSON.parse(await handBackTool(fold, () => 0, back => { kept = back }).run({ items, status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
    memberLifecycle.finish(fold, { answer: '', handBack: kept }, 'now')
    expect(fold.result).toBe('폴드8 512GB 가격: 239만 원\n폴드8 512GB 출시일 8월')
    expect(fold.sources).toEqual(['https://gone.example/a', 'https://live.example/b'])
    expect(card([fold])).toEqual([{ who: 'helper 1', state: 'done', result: fold.result, sources: fold.sources }])
  })
})

describe('an address with a note written after it', () => {
  it('is taken as that address alone, beside a name the part\'s tools returned', async () => {
    let kept: Parameters<Parameters<typeof handBackTool>[2]>[0] | undefined
    const noted = [{ text: '빵집 문은 동틀 무렵 열려요.', sources: ['https://bakery.example/hours (가게 공지, 2026.11.03)', '가게 메모'] }]
    expect(JSON.parse(await handBackTool({ brief: '동네 빵집 여는 시간' }, () => 0, back => { kept = back }, new Set(['가게 메모'])).run({ items: noted, status: 'done' }, { task: '' }))).toMatchObject({ accepted: true })
    expect(kept!.items[0]!.sources).toEqual(['https://bakery.example/hours', '가게 메모'])
  })
})

describe('c13b r2: a results page a helper cites is handed over as cited', () => {
  const helper = (id: string, brief: string, result: string, sources: string[]): TeamMember => ({ id, parentId: null, depth: 1, role: id, brief, lookup: true, state: 'done', sessionKey: `s-${id}`, hiredAt: 'now', result, sources })
  it('a results page a helper cites stays beside its article in the result and the sources, as the helper gave them', () => {
    const dyson = helper('m1', '다이슨 에어랩 2 가격', '가격: 749,000원 — https://search.daum.net/search?q=airwrap2\n에어랩 2 가격 749,000원 판매 시작 — https://store-x.example/airwrap2 https://search.naver.com/search.naver?query=airwrap', ['https://search.daum.net/search?q=airwrap2'])
    const kettle = helper('m2', '발뮤다 전기주전자 가격', '가격: 21만 원 — https://search.daum.net/search?q=balmuda', ['https://search.daum.net/search?q=balmuda'])
    expect(card([dyson, kettle]).map(one => [one.result, one.sources])).toEqual([[dyson.result, dyson.sources], [kettle.result, kettle.sources]])
  })
})

describe('c13b r2: no verdict stands between the rows and the writer', () => {
  const rows = ['- 수원 미디어아트 전시 — https://h.example/1 — 전시 — 12월 2일', '- 수원 사진전 — https://i.example/2 — 전시 — 12월 3일']
  const out = ['results for "수원 전시" at https://search.example/q:', ...rows].join('\n')
  it('both real rows reach the writer and nothing says none was found', async () => {
    const seen = await looked('수원 전시 두 군데 골라줘', [search([out])], [{ tool: 'search_web', args: { query: '수원 전시' } }], 'x')
    expect(seen.jobs).toHaveLength(1)
    expect(seen.got).toEqual([out])
    for (const row of rows) expect(seen.got[0]).toContain(row)
    expect(seen.got[0]).not.toMatch(/None of the|Only \d+ of/)
  })
  it('what the helper read reaches it row for row for its hand-back, with the results page as its source', async () => {
    const seen = await looked('수원 전시 두 군데 골라줘', [search([out])], [{ tool: 'search_web', args: { query: '수원 전시' } }], 'x')
    expect(seen.got[0]!.split('\n').filter(line => line.startsWith('- '))).toEqual(rows)
    expect(seen.sources).toEqual(['https://search.example/q'])
  })
})

describe('c13b r3: a row out of the asked period is gone; a stand-in source must say the same thing', () => {
  it('the period is the search\'s own marker, not a judge: the marker line and every row, older ones too, reach the model as returned, and the host searches no further', async () => {
    const first = ['results for "광주 공연" at https://search.example/q:', '- 광주 재즈 공연 — https://j.example/1 — 12월 5일', '- 광주 국악 공연 — https://k.example/2 — 12월 6일', '- 작년 광주 록 공연 — https://l.example/3 — 2025년 12월 5일'].join('\n')
    const marked = first.replace('\n- 광주 재즈', '\nThe first 2 are from the last week; the ones after them are older.\n- 광주 재즈')
    const s = search([marked])
    const out = await looked('다음 주 광주에서 하는 공연 3개', [s], [{ tool: 'search_web', args: { query: '광주 공연' } }], '두 개만 다음 주 공연이에요.')
    expect(out.got).toEqual([marked])
    expect(s.queries).toEqual(['광주 공연'])
    expect(out.got[0]).toContain('The first 2 are from the last week; the ones after them are older.')
    expect(out.got[0]).toContain('https://l.example/3')
    expect(out.got[0]!.split('\n').filter(line => line.startsWith('- '))).toHaveLength(3)
    expect(out.answer).toBe('두 개만 다음 주 공연이에요.')
  })
  it('a line of another thing with the same figure never takes over a source: each line keeps the address it was written with', () => {
    const helper = (result: string): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: '이어폰', brief: '무선 이어폰 소니 가격', lookup: true, state: 'done', sessionKey: 's', hiredAt: 'now', result, sources: [] })
    const other = helper('소니 WF-1000XM6 가격: 359,000원 — https://gone.example/sony\n보스 QC 울트라 가격: 359,000원 — https://live.example/bose')
    expect(card([other])[0]!.result).toBe(other.result)
  })
  it('stack-13 (c13b r3 #1): a line naming a longer model keeps its own address, and so does the asked model\'s line', () => {
    const helper = (brief: string, result: string): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: '청소기', brief, lookup: true, state: 'done', sessionKey: 's', hiredAt: 'now', result, sources: [] })
    const plus = helper('로보락 S9 가격', '로보락 S9 가격: 1,290,000원 — https://gone.example/s9\n로보락 S9 MaxV 가격: 1,290,000원 — https://live.example/maxv')
    expect(card([plus])[0]!.result!.split('\n')).toEqual(['로보락 S9 가격: 1,290,000원 — https://gone.example/s9', '로보락 S9 MaxV 가격: 1,290,000원 — https://live.example/maxv'])
  })
})

describe('stack-13: what makes a row the asked thing is told to the one who reads the rows', () => {
  it('a teammate\'s persona carries the member rule once: report from the rows that hold what the brief asks, and label a value that belongs to another thing', () => {
    const member: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '맛집', brief: '부산 해산물 식당 개업 소식 4개', lookup: true, state: 'hired', sessionKey: 's', hiredAt: 'now' }
    expect(memberPersona(member).rule).toBe(MEMBER_RULE)
    expect(memberPersona({ ...member, lookup: false }).rule).toBe(MEMBER_RULE)
    expect(memberPersona({ ...member, lookup: true, givenBy: { task: 't', part: 'm0' } }).rule).toBe(MEMBER_RULE)
    expect(judged(MEMBER_RULE, memberPersona(member))).toEqual(JUDGED)
    expect(MEMBER_RULE).not.toMatch(/\p{Script=Hangul}/u)
    expect(memberPersona(member).who).not.toContain(MEMBER_RULE)
  })
})

describe('separate lookups are unnamed parts of one job', () => {
  it('three questions that do not depend on each other start together as unnamed parts; each hand-back keeps its addresses and one that could not finish is said to be missing', async () => {
    const paths = await initVault(await tmpVaultRoot('unnamed-parts'), { git: false })
    await createBot(paths, { name: '엔그램' })
    const ask = '마포, 은평, 서대문 구립 도서관 이번 주 휴관일'
    const task: DelegatedTask = { id: 't1', goal: ask, botId: 'b1', state: 'running', turns: 1, createdAt: 'now', updatedAt: 'now', approvals: [], log: [] }
    const later: string[][] = []
    const host: AssignHost = {
      change: async work => work(task, [task]),
      release: async () => {},
      later: async ids => { later.push(ids) },
      running: async () => [],
      ...peerEnds(paths, task),
      job: () => ({ change: host.change, later: host.later }),
    }
    const out = JSON.parse(await assignTool(paths, host, () => undefined).run({ ask, parts: [{ brief: '마포 구립 도서관 이번 주 휴관일' }, { brief: '은평 구립 도서관 이번 주 휴관일' }, { brief: '서대문 구립 도서관 이번 주 휴관일' }] }, { task: '' })) as { started: { who: string }[] }
    const members = task.team!.members
    expect(out.started).toHaveLength(3)
    expect(members.map(m => [m.role, m.botId, m.lookup, m.state])).toEqual([['helper', undefined, true, 'hired'], ['helper', undefined, true, 'hired'], ['helper', undefined, true, 'hired']])
    expect(later).toEqual([members.map(m => m.id)])
    for (const [i, m] of members.slice(0, 2).entries()) {
      let kept: Parameters<Parameters<typeof handBackTool>[2]>[0] | undefined
      await handBackTool(m, () => 0, got => { kept = got }).run({ items: [{ text: `${i + 1}번 도서관은 목요일에 쉬어요.`, sources: [`https://lib-${i + 1}.example/notice`] }], status: 'done' }, { task: '' })
      memberLifecycle.finish(m, { answer: '', handBack: kept }, 'now')
    }
    memberLifecycle.finish(members[2]!, { answer: 'the page did not open' }, 'now')
    const handed = card(members)
    expect(handed.slice(0, 2).map(one => one.state)).toEqual(['done', 'done'])
    expect([members[2]!.unfinished, members[2]!.result, handed[2]!.state, handed[2]!.result]).toEqual([true, undefined, 'ended:no-result', undefined])
    expect(handed.map(one => one.sources ?? [])).toEqual([['https://lib-1.example/notice'], ['https://lib-2.example/notice'], []])
  })
})
