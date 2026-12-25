import { describe, expect, it } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { ANSWER_NOW, runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'
import { unwrapped } from './outside-text.js'
import { navigationTools } from '../src/bot-navigation-tools.js'
import type { BotToolDeps } from '../src/bot-tools.js'
import { continuationPrompt, type MemberData, type TeamMember } from '../src/delegated-tasks.js'
import { HAND_BACK_MS, keepSources, MEMBER_RULE, memberPersona, settleMember, TEAM_ANSWER_MS } from '../src/team-hire-tools.js'
import { judged, JUDGED } from './rules.js'
import { readCard, type CardPart } from './result-card.js'

const ASK = '국내 로봇 스타트업 인수 뉴스 4개'
const row = (n: number, title: string) => ({ title, url: `https://press-${n}.example/${n}`, says: `로봇 업계 소식 ${n}`, when: `${n}일 전` })
function finder(rows: ReturnType<typeof row>[], batchReads = true) {
  const fetched: string[] = []
  const fetchPage = async (url: string, signal?: AbortSignal) => {
    fetched.push(url)
    if (signal?.aborted) throw new Error('stopped')
    return { url, title: '', text: rows.map(one => `${one.title}\n${one.says}\n`).join('\n'), links: rows.flatMap(one => [{ text: one.title, url: one.url }, { text: one.when, url: one.url }]) }
  }
  const tool = navigationTools({ courier: { fetchPage }, guided: false, batchReads, searchTemplate: async () => 'https://find.example/?q={q}' } as unknown as BotToolDeps).find(one => one.name === 'search_web')!
  return { fetched, tool }
}
async function session(tool: AgentTool, ask: string, queries: string[], finishAfter?: number): Promise<{ got: string[]; raw: string[] }> {
  const got: string[] = [], raw: string[] = [], finish = new AbortController()
  const kept: AgentTool = { ...tool, run: async (args, context) => { const out = await tool.run(args, context); raw.push(out); return out } }
  const engine = { id: 'claude', runTools: async (job: ToolSessionJob) => {
    for (const [i, query] of queries.entries()) { if (i === finishAfter) finish.abort(); got.push(unwrapped(String(await job.tools[0]!.run({ query, kind: 'news' })))) }
    return { answer: '' }
  } } as unknown as Engine
  await runToolSession({ engine, workdir: 'C:/tmp' as EngineCwd, tools: [kept] }, ask, { lookup: true, finishNow: finish.signal })
  return { got, raw }
}
const addresses = (out: string): string[] => out.split('\n').filter(line => line.startsWith('- ')).map(line => / — (https?:\S+)/.exec(line)![1]!)
const four = [row(1, '로봇 스타트업 모션웍스 인수 완료'), row(2, '물류 로봇 스타트업 인수 계약 체결'), row(3, '로봇 스타트업 인수 바람, 업계 전망'), row(4, '로봇 스타트업 자금 한파에도 인수 문의')]
const member = (id: string, role: string, brief: string, data: MemberData): TeamMember => {
  const m: TeamMember = { id, parentId: null, depth: 1, role, brief, botId: `bot-${id}`, lookup: true, state: 'working', sessionKey: `s-${id}`, hiredAt: new Date().toISOString() }
  settleMember(m, { answer: '', handBack: { items: data.facts.map(f => ({ text: f.text, sources: [f.url] })), status: 'done' } }, new Date().toISOString())
  return m
}

const card = (members: TeamMember[]): CardPart[] => readCard(continuationPrompt({ id: 't', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: members.map(m => ({ ...m, background: true as const })), hires: members.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')).parts

describe('c14a: a counted lookup looks further only by the reader\'s own choice, on the one deadline', () => {
  it('4 rows seen for 4 asked: one search, and every row, a plain deal or a row that only touches the topic, goes to the reader', async () => {
    const { tool, fetched } = finder(four)
    const out = await tool.run({ query: ASK, kind: 'news' }, { task: ASK })
    expect(fetched).toHaveLength(1)
    expect(addresses(out).sort()).toEqual(four.map(one => one.url).sort())
    expect(out).toContain('They asked for 4')
    expect(out).not.toMatch(/The first \d+ are from the last|None is from the last/)
  })

  it('the reader is told to search once more while rows are short; each call runs whole until the part is told to finish, and the next one is not run', async () => {
    const { tool, fetched } = finder(four.slice(0, 2))
    const { got, raw } = await session(tool, ASK, [ASK, '로봇 기업 합병 뉴스', '로봇 벤처 매각 뉴스'], 2)
    expect(got[0]).toContain('When fewer than 4 are here, search once more in other words before you answer.')
    expect(got[0]).toBe(raw[0])
    expect(addresses(got[1]!)).toHaveLength(2)
    expect(got[1]).toBe(raw[1])
    expect(got[2]).toBe(ANSWER_NOW)
    expect(fetched).toHaveLength(2)
  })

  it('other words are the teammate\'s to pick, never a third search; a short count reaches the result step as the finds themselves, and saying what is missing is the note\'s rule', () => {
    expect(judged(MEMBER_RULE, memberPersona({ role: 'r', lookup: true } as TeamMember))).toEqual(JUDGED)
    expect(MEMBER_RULE).not.toMatch(/\p{Script=Hangul}/u)
    const facts = [1, 2].map(n => ({ text: `로봇 회사 ${n}곳이 인수됐어요.`, url: `https://press-${n}.example/${n}`, site: '로봇신문' }))
    const reports = card([member('m1', '한결', ASK, { facts })])
    expect(reports[0]!.who).toBe('한결')
    expect(reports[0]!.state).toBe('done')
    expect(reports[0]!.result!.split('\n')).toHaveLength(2)
    expect(reports[0]!.sources).toEqual(facts.map(f => f.url))
  })

  it('every row a search returns reaches the teammate in the search\'s order, and the results page is noted as read', async () => {
    const rows = [row(1, '로봇 스타트업 인수 동향 정리'), row(2, '로봇 스타트업 알파봇 인수'), row(3, '로봇 스타트업 베타암 인수'), row(4, '로봇 스타트업 감마휠 인수'), row(5, '로봇 스타트업 델타핸드 인수')]
    const seen = new Set<string>(), { tool, fetched } = finder(rows)
    const out = await keepSources(tool, seen).run({ query: ASK, kind: 'news' }, { task: '로봇 스타트업 인수 뉴스 3개' })
    const shown = addresses(out)
    expect([...shown].sort()).toEqual(rows.map(one => one.url).sort())
    expect(fetched).toHaveLength(1)
    expect([...out.matchAll(/https:\/\/press-\d\.example\/\d/g)].map(one => one[0])).toEqual(shown)
    expect([...seen]).toEqual([`https://find.example/?q=${encodeURIComponent(ASK)}`])
  })

  it('the deadline is the one clock: a call made 15 s into the turn still runs whole, with no closing line', async () => {
    const { tool, fetched } = finder(four)
    const now = 15_000
    const { got, raw } = await session(tool, ASK, [ASK])
    expect(TEAM_ANSWER_MS - now).toBeGreaterThanOrEqual(HAND_BACK_MS)
    expect(fetched).toHaveLength(1)
    expect(got).toEqual(raw)
    expect(addresses(got[0]!)).toHaveLength(4)
  })

  it('a stopped turn starts no further search', async () => {
    const stop = new AbortController()
    const { tool, fetched } = finder(four)
    stop.abort()
    await expect(tool.run({ query: ASK, kind: 'news' }, { task: ASK, signal: stop.signal })).rejects.toThrow('stopped')
    expect(fetched).toHaveLength(1)
  })

  it('a row whose title does not say enough is the reader\'s to open: the search says so in its own lines and a fact no row shows is read from the likeliest page before it is called missing', async () => {
    const out = await finder(four).tool.run({ query: ASK, kind: 'news' }, { task: ASK })
    expect(out).toContain('When a title does not say enough, open the article (read_pages).')
    expect(out).toContain('When none of them shows it, open the likeliest one (read_pages for several) and answer from that page')
    const single = await finder(four, false).tool.run({ query: ASK, kind: 'news' }, { task: ASK })
    expect(single).toContain('When a title does not say enough, open the article. When fewer')
    expect(single).toContain('When none of them shows it, open the likeliest one and answer from that page; a fact is missing only when a page you read lacks it.')
    expect(single).not.toContain('read_pages')
    expect(judged(MEMBER_RULE, memberPersona({ role: 'r', lookup: true } as TeamMember)).tool).toBeUndefined()
  })
})

describe('a teammate\'s facts reach the result step one by one', () => {
  it('two wordings of the same event and a page that lists several are all handed back, each on its own line with its own page', () => {
    const page = 'https://stage.example.kr/busan/spring'
    const data: MemberData = { facts: [
      { text: '부산 시립 무용단 봄 정기 공연이 4월 11일에 열려요.', url: page, site: '시립', date: '4월 11일' },
      { text: '시립 무용단 봄 공연, 4월 11일 저녁이에요.', url: `${page}/0411`, site: '시립', date: '4월 11일' },
      { text: '부산 봄 공연 모음이에요.', url: 'https://stage.example.kr/busan', site: '시립', listing: true, name: '공연 모음' },
    ] }
    const m = member('m1', '소담', '부산 봄 공연 일정', data)
    const reports = card([m])
    expect(reports[0]!.result!.split('\n')).toHaveLength(3)
    expect(reports[0]!.result).toBe(data.facts.map(f => f.text).join('\n'))
    expect(reports[0]!.sources).toEqual(data.facts.map(f => f.url))
  })
})
