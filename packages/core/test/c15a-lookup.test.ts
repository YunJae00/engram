import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { ANSWER_NOW, runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'
import { unwrapped } from './outside-text.js'
import { navigationTools } from '../src/bot-navigation-tools.js'
import type { BotToolDeps } from '../src/bot-tools.js'
import { askedCount as partCount } from '../src/company-tools.js'
import { continuationPrompt, type TeamMember } from '../src/delegated-tasks.js'
import { askedCount, searchResults, withoutRepeats } from '../src/search-template.js'
import { settleMember } from '../src/team-hire-tools.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'
import { readCard } from './result-card.js'

beforeEach(() => { fakeClock() })

type Row = { title: string; url: string; says: string }
const row = (n: number, title: string, host = `daily-${n}.example`): Row => ({ title, url: `https://${host}/${n}`, says: `전통시장 소식 ${n}` })
const page = (rows: Row[]) => ({ text: rows.map(one => `${one.title}\n${one.says}\n`).join('\n'), links: rows.map(one => ({ text: one.title, url: one.url })) })
function finder(rows: Row[], fetchPage: (url: string, signal?: AbortSignal) => Promise<unknown> = async url => ({ url, title: '', ...page(rows) })) {
  const fetched: string[] = []
  const tool = navigationTools({ courier: { fetchPage: (url: string, signal?: AbortSignal) => { fetched.push(url); return fetchPage(url, signal) } }, guided: false, searchTemplate: async () => 'https://find.example/?q={q}' } as unknown as BotToolDeps).find(one => one.name === 'search_web')!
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
const ASK = '전통시장 야시장 개장 뉴스 4개만'
const four = [row(1, '서문 전통시장 야시장 개장'), row(2, '남부 전통시장 야시장 개장 확정'), row(3, '전통시장 야시장 개장 붐, 상인들 기대'), row(4, '전통시장 야시장 개장 검토 중인 곳들')]

describe('c15a: a counted lookup hands on every row; which ones count is the reader\'s call', () => {
  it('2 plain rows and 2 that only touch the topic, for 4 asked: all 4 are results, none dropped as a repeat of another', () => {
    const { text, links } = page(four)
    const listed = searchResults(links, text, ASK, 'https://find.example/?q=x', 16)
    expect(listed.map(one => one.url).sort()).toEqual(four.map(one => one.url).sort())
    expect(listed.map(one => one.snippet).sort()).toEqual(four.map(one => one.says).sort())
    expect(withoutRepeats(listed, ASK)).toHaveLength(4)
  })

  it('4 rows for 4 asked: the search writes its count line once and no line about a shortfall or an older period', async () => {
    const { tool, fetched } = finder(four)
    const out = await tool.run({ query: ASK, kind: 'news' }, { task: ASK })
    expect(fetched).toHaveLength(1)
    expect(addresses(out)).toHaveLength(4)
    expect(out.split('They asked for 4')).toHaveLength(2)
    expect(out).not.toMatch(/are from the last|None is from the last|came back empty/)
  })

  it('more rows than asked: every row is shown; the search counts only news-style counters, and a teammate\'s part counts 2 to 10 of its own', async () => {
    for (const [ask, n] of [['주말 야시장 먹거리 뉴스 2개', 2], ['야시장 축제 뉴스 5건 알려줘', 5]] as const) {
      const rows = Array.from({ length: n + 1 }, (_, i) => row(i + 1, `야시장 먹거리 축제 뉴스 ${i + 1}탄`))
      const out = await finder(rows).tool.run({ query: ask, kind: 'news' }, { task: ask })
      expect(addresses(out), ask).toHaveLength(n + 1)
      expect(out, ask).toContain(`They asked for ${n}: list the ${n} rows`)
    }
    expect(askedCount('여행 에세이 2권 추천')).toBeUndefined()
    expect(askedCount('전주 국밥집 5곳 알려줘')).toBeUndefined()
    expect(partCount('홍보 문구 세 줄 써줘')).toBe(3)
    expect(partCount('야시장 소식 12개')).toBe(0)
    expect(partCount('야시장 일정 알려줘')).toBe(0)
  })

  it('second-hand rows: a blog or café post is listed after the other results', () => {
    const rows = [row(1, '별빛폰 출시일 정리한 글', 'blog.naver.com'), row(2, '별빛전자, 별빛폰 출시일 3월 9일 확정', 'maker.example'), row(3, '별빛폰 출시일 떴네요', 'cafe.naver.com')]
    const { text, links } = page(rows)
    const listed = searchResults(links, text, '별빛폰 출시일', 'https://find.example/?q=x')
    expect(listed[0]!.url).toBe('https://maker.example/2')
    expect(listed.slice(1).map(one => one.url).sort()).toEqual(['https://blog.naver.com/1', 'https://cafe.naver.com/3'])
  })

  it('a first-hand fact and a second-hand one about the same thing are both handed back, in the order the teammate gave them, with the pages it read', () => {
    const blog = { text: '달맞이 수영장이 5월 3일에 다시 연대요.', url: 'https://blog.example/7', site: '블로그' }
    const city = { text: '달맞이 수영장은 5월 3일에 재개장해요.', url: 'https://city.example/news/3', site: '구청' }
    const other = { text: '해맞이 체육관은 6월에 공사를 마쳐요.', url: 'https://city.example/news/4', site: '구청' }
    const m: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '이든', brief: '구립 체육시설 재개장 소식', botId: 'bot-m1', lookup: true, state: 'working', sessionKey: 's', hiredAt: new Date().toISOString() }
    settleMember(m, { answer: '', handBack: { items: [blog, city, other].map(f => ({ text: f.text, sources: [f.url] })), status: 'done' } }, new Date().toISOString())
    const reports = readCard(continuationPrompt({ id: 't', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: [{ ...m, background: true }], hires: 1, maxHires: 8, maxDepth: 3, big: false } }, 'report')).parts
    expect(reports[0]!.result!.split('\n')).toEqual([blog.text, city.text, other.text])
    expect(reports[0]!.sources).toEqual([blog.url, city.url, other.url])
    for (const fact of [blog, city, other]) expect(reports[0]!.result).toContain(fact.text)
  })

  it('"멈춰" while a search is loading ends it at once; no further search starts', async () => {
    const stop = new AbortController()
    const { tool, fetched } = finder(four, (_url, signal) => new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true }); setTimeout(() => stop.abort(), 50) }))
    const started = Date.now()
    await expect(tool.run({ query: ASK, kind: 'news' }, { task: ASK, signal: stop.signal })).rejects.toThrow('stopped')
    expect(Date.now() - started).toBeLessThan(500)
    expect(fetched).toHaveLength(1)
  })

  it('a helper\'s search reads its own deadline: until it is told to finish the search runs whole, and once told it does not run', async () => {
    const { tool, fetched } = finder(four)
    const { got, raw } = await session(tool, ASK, [ASK, ASK], 1)
    expect(raw).toHaveLength(1)
    expect(addresses(got[0]!)).toHaveLength(4)
    expect(got[0]).toBe(raw[0])
    expect(got[1]).toBe(ANSWER_NOW)
    expect(fetched).toHaveLength(1)
  })
})
