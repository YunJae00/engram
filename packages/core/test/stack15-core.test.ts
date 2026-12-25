import { beforeEach, describe, expect, it } from 'vitest'
import type { TeamMember } from '../src/delegated-tasks.js'
import type { AgentTool } from '../src/agent-loop.js'
import { searchResults, withoutRepeats } from '../src/search-template.js'
import { keepSources, MEMBER_RULE, memberPersona } from '../src/team-hire-tools.js'
import { judged, JUDGED } from './rules.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const RESULTS = 'results for "솔숲 도서관 개관" at https://search.example/?q=library:\n- 솔숲 도서관 개관 안내 — https://city.example/library — 3월 2일 문을 열어요 — 2월 20일\n- 솔숲 도서관 다녀온 후기 — https://blog.naver.com/reader/77 — 개관 첫날 풍경'
const searching = (run: AgentTool['run']): AgentTool => ({ name: 'search_web', effect: 'read', description: '', argsSchema: {}, run })

describe('a first-hand page stands ahead of a second-hand one with the same words, before any model reads the results', () => {
  it('the city\'s own page is listed before the blog post, and the lookup rule has the member cite it first', () => {
    const rows = searchResults([{ text: '솔숲 도서관 3월 2일 개관해요', url: 'https://blog.naver.com/reader/77' }, { text: '솔숲 도서관 3월 2일 개관해요', url: 'https://city.example/library' }], '', '솔숲 도서관 개관')
    expect(rows.map(row => row.url)).toEqual(['https://city.example/library', 'https://blog.naver.com/reader/77'])
    expect(judged(MEMBER_RULE, memberPersona({ role: 'r', lookup: true } as TeamMember))).toEqual(JUDGED)
  })
  it('the same event found again on another site is one row: nothing is added', () => {
    const first = { title: '솔숲 도서관 3월 2일 개관 확정', url: 'https://city.example/library', snippet: '', date: '2월 20일' }
    expect(withoutRepeats([first, { ...first, url: 'https://news.example/library' }], '도서관 소식')).toEqual([first])
  })
})

describe('no judge stands between a search and the member that asked for it', () => {
  it('the results reach the member byte for byte, whatever words surround the rows, and the judge is gone from the core', async () => {
    const seen = new Set<string>()
    const out = await keepSources(searching(async () => RESULTS), seen).run({ query: '솔숲 도서관 개관' }, { task: '' })
    expect(out).toBe(RESULTS)
    expect([...seen]).toEqual(['https://search.example/?q=library'])
    for (const page of ['https://city.example/library', 'https://blog.naver.com/reader/77']) expect(out).toContain(page)
  })
  it('a search that says nothing readable, fails or never ends is the tool\'s own outcome: nothing is kept and no verdict is waited for', async () => {
    const seen = new Set<string>()
    expect(await keepSources(searching(async () => '검색 결과를 읽지 못했어요'), seen).run({}, { task: '' })).toBe('검색 결과를 읽지 못했어요')
    await expect(keepSources(searching(async () => { throw new Error('busy') }), seen).run({}, { task: '' })).rejects.toThrow('busy')
    const stuck = keepSources(searching(() => new Promise<string>(() => undefined)), seen).run({}, { task: '' })
    expect(await Promise.race([stuck, new Promise<string>(resolve => setTimeout(() => resolve('still searching'), 30))])).toBe('still searching')
    expect([...seen]).toEqual([])
  })
})
