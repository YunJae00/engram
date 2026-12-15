import { readFileSync, existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import * as core from 'core'
import { continuationPrompt, isSearchPage, type AgentTool, type DelegatedTask, type Engine, type TeamMember, type ToolSessionJob } from 'core'
import { answer as answerAsk, openWorld } from '../src/main/answer.js'
import { inside } from '../../../packages/core/test/outside-text.js'
import { readCard } from '../../../packages/core/test/result-card.js'

const source = (file: string) => readFileSync(fileURLToPath(new URL(`../src/main/${file}`, import.meta.url)), 'utf8')
const ipc = source('ipc.ts'), runner = source('team-runner.ts')

it('stack-9: a replacement stops no round of its own, and no host table reads a split ask', () => {
  const own = readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')
  for (const file of [own, ipc]) expect(file).not.toMatch(/laneChanges|swapRounds|solo = /)
  expect(existsSync(new URL('../src/main/fast-lane.ts', import.meta.url))).toBe(false)
})

it('stack-9: no host search runs for a teammate before its first engine call; it searches with its own words', () => {
  expect(Object.keys(core).filter(key => /^(firstSearches|firstFound|makerFirst|makerOf|searchWords|pointQueries)$/.test(key))).toEqual([])
  expect(runner).not.toMatch(/firstSearches|pointQueries\(|already run for you/)
})

it('stack-9: one search-page test', () => {
  const tools = readFileSync(fileURLToPath(new URL('../../../packages/core/src/company-tools.ts', import.meta.url)), 'utf8')
  const core = (file: string) => readFileSync(fileURLToPath(new URL(`../../../packages/core/src/${file}`, import.meta.url)), 'utf8')
  expect(core('team-hire-tools.ts').match(/export const isSearchPage = /g)).toHaveLength(1)
  expect(readFileSync(fileURLToPath(new URL('../src/main/part-tools.ts', import.meta.url)), 'utf8')).toContain('!isSearchPage(url)')
  expect(tools).not.toMatch(/\[\?&\]\(q\|query\)=/)
  expect(isSearchPage('https://www.bing.com/search?q=linear')).toBe(true)
  expect(isSearchPage('https://linear.app/changelog')).toBe(false)
})

it('stack-9: a hand-off posts no early bubble; the one result waits for the last part', () => {
  expect(runner.slice(runner.indexOf('async function chain('), runner.indexOf('async function dispatch('))).not.toContain('report?.(')
})

it('stack-9 (c9a Codex r3): the statistic row reaches the model with the rest; the host adds nothing after the answer and cuts nothing from it', async () => {
  const ask = '요즘 국내 AI 스타트업 투자 뉴스 5개만 출처랑 같이 정리해줘', names = ['메디인테크', '업스테이지', '뤼튼', '리벨리온', '아크']
  const held = [`results for "x" at https://search.naver.com/search.naver?query=x:`,
    ...names.map((name, i) => `- ${name}, 100억 원 투자 유치 — https://news.example/${i} — 투자 — 11월 ${i + 1}일`), '- 올해 벤처투자 역대 최대 — https://news.example/bg — 통계 — 11월 9일'].join('\n')
  const answer = ['요즘 투자 소식 네 개예요.', '', ...names.slice(0, 4).map((name, i) => `${i + 1}. ${name}가 100억 원을 유치했어요. [기사](https://news.example/${i})`), '', '더 찾으면 알려드릴게요.'].join('\n')
  expect(answer).toContain('더 찾으면')
  const quick = vi.fn(async () => '')
  let out = ''
  const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, acts: false, run: async () => held }
  const engine = { id: 'claude', quick, detect: async () => ({ installed: true, loggedIn: true }), runTools: async (job: ToolSessionJob) => { out = inside(String(await job.tools.find(one => one.name === 'search_web')!.run({ query: 'q' })), 'search_web')!; return { answer } } } as unknown as Engine
  const dir = await mkdtemp(join(tmpdir(), 'stack9-'))
  const result = await answerAsk(await openWorld(dir, engine), ask, { tools: [search], ack: { interactive: false } }).finally(() => rm(dir, { recursive: true, force: true }))
  expect(out).toBe(held)
  expect(out.split('\n').filter(line => line.startsWith('- ')).map(line => / — (https?:\/\/\S+)/.exec(line)![1])).toEqual([...names.map((_, i) => `https://news.example/${i}`), 'https://news.example/bg'])
  expect(quick).not.toHaveBeenCalled()
  expect(result.result?.answer).toBe(answer)
})

it('stack-9: a teammate\'s line on how many there are is handed to the lead once, in the teammate\'s own words, with nothing written over it', () => {
  const m = { id: 'm1', parentId: null, depth: 1, role: '지민', brief: '다음 달 서울 IT 행사 일정 정리', botId: 'bot-1', voice: '차분하고 또박또박', title: '다음 달 서울 IT 행사 일정 정리', lookup: true as const, query: '2026년 12월 서울 IT 행사 일정', background: true as const, state: 'released' as const, sessionKey: 's', hiredAt: '2026-11-17T07:55:08.846Z', finishedAt: '2026-11-17T07:55:17.834Z',
    result: '12월 2일~4일: 소프트웨이브 2026(제11회 대한민국 소프트웨어 대전) - COEX Hall A, AI·SW 비즈니스 전시회 — https://www.coex.co.kr/exhibitions/sw-2026/\n\n확실한 일정은 이거 하나예요. 나머지 검색 결과는 날짜가 2026년 12월로 명시되지 않거나 서울 IT 행사와 직접 관련이 없었어요.',
    sources: ['https://search.naver.com/search.naver?query=x'], review: { ok: true, note: 'auto' } }
  const task = { id: 't', goal: m.brief, botId: 'lead', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: [m as TeamMember], hires: 1, maxHires: 8, maxDepth: 3, big: false } } as DelegatedTask
  const out = continuationPrompt(task, 'report')
  expect(readCard(out).parts).toEqual([{ who: '지민', state: 'done', result: m.result, sources: m.sources }])
  expect(out.match(/확실한 일정은 이거 하나예요/g)).toHaveLength(1)
  expect(out).not.toMatch(/지민이 찾아보니|\[출처\]/)
})
