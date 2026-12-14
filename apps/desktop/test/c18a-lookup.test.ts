import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { continuationPrompt, createTask, updateTask, type AgentTool, type TeamMember, type VaultPaths } from 'core'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: vi.fn() }))
import { teamRunner, type TurnKit } from '../src/main/team-runner.js'
import { assigned } from './assigned.js'
import { fakeClock } from './helpers/fake-clock.js'
import { readCard } from '../../../packages/core/test/result-card.js'
const handed = (members: readonly TeamMember[]) => readCard(continuationPrompt({ id: 'job', goal: '', botId: 'lead', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: [...members], hires: members.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')).parts

beforeEach(() => { fakeClock() })

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const vault = async (tag: string): Promise<VaultPaths> => { await mkdir(temporary, { recursive: true }); return { cache: join(await mkdtemp(join(temporary, `engram-c18a-${tag}-`)), '.engram') } as unknown as VaultPaths }
const TOWNS = ['울산', '포항', '경주', '안동']
const FEE = (town: string): string => `https://cable.example/${encodeURIComponent(town)}/fee`
const tick = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const results = (query: string, rows: string[]): string => [`results for "${query}" at https://search.example/?q=${encodeURIComponent(query)}:`, ...rows].join('\n')

describe('c18a: a first-hand read is the helper\'s evidence (4-part split)', () => {
  it('each helper opens its own page: the lead gets every helper\'s sentence as written with the page it read; a page that did not open leaves that helper\'s own hedged words', async () => {
    const paths = await vault('split'), ask = '울산 포항 경주 안동 케이블카 요금 알려줘'
    const created = await createTask(paths, ask, 'b1')
    await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1; t.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false } })
    const opened: string[] = [], quick: string[] = []
    const town = (text: string): string => TOWNS.find(one => text.includes(one)) ?? '울산'
    const search: AgentTool = { name: 'search_web', effect: 'read', description: '', argsSchema: {}, acts: false, run: async args => {
      const q = String(args['query']), at = town(q); await tick(20)
      return results(q, [`- ${at} 케이블카 요금 안내 — ${FEE(at)} — ${at} 케이블카 이용 안내 — 11월 20일`, `- ${at} 여행 소식 — https://news.example/${encodeURIComponent(at)} — ${at} 관광 이야기 — 11월 19일`])
    } }
    const open: AgentTool = { name: 'open_page', effect: 'read', description: '', argsSchema: {}, acts: false, run: async args => {
      const url = String(args['url']), at = town(decodeURIComponent(url)); opened.push(url); await tick(20)
      return at === '안동' ? 'that did not work: the page did not load' : `page "${at} 케이블카 요금 안내":\n${at} 케이블카 요금 안내\n어른(대인) 왕복 1만 8천 원, 어린이 1만 3천 원. 매일 9시부터 운행해요.`
    } }
    const said = (at: string, fee: string): string => `${at} 케이블카는 ${fee}이에요. [${at} 케이블카](${FEE(at)})`
    const run: Run = async (deps, prompt, options = {}) => {
      options.onStart?.()
      const part = prompt.split('Your part:\n')[1]?.split('\n')[0] ?? '', at = town(part), context = { task: prompt, ...(options.signal ? { signal: options.signal } : {}) }
      await deps.tools.find(t => t.name === 'search_web')!.run({ query: `${at} 케이블카 요금` }, context)
      const seen = await deps.tools.find(t => t.name === 'open_page')!.run({ url: FEE(at) }, context)
      await tick(20)
      await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [{ text: said(at, /어른\(대인\) 왕복 1만 8천 원/.test(seen) ? '어른 왕복 1만 8천 원' : '왕복 1만 8천 원쯤'), sources: [FEE(at)] }], status: 'done' }, { task: '' })
      return { answer: '', steps: [], fellBack: false }
    }
    const engine = { id: 'claude', quick: async (prompt: string) => { quick.push(prompt); return '' } } as unknown as TurnKit['engine']
    const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
    const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => ask, toolsFor: async one => [...team.tools(one, kit, () => undefined), search, open] }
    const members = await assigned(paths, team, kit, created.id, TOWNS.map(at => ({ brief: `${at} 케이블카 어른 왕복 요금` })))
    for (const at of TOWNS) expect(opened).toContain(FEE(at))
    for (const at of TOWNS.slice(0, 3)) {
      const m = members.find(one => one.brief.startsWith(at))!
      expect(m.sources).toContain(FEE(at))
      expect('proof' in m).toBe(false)
      expect(m.data).toBeUndefined()
      expect(m.result).toBe(said(at, '어른 왕복 1만 8천 원'))
    }
    expect(quick).toHaveLength(0)
    const back = handed(members)
    expect(back.map(one => one.result)).toEqual(TOWNS.map(at => said(at, at === '안동' ? '왕복 1만 8천 원쯤' : '어른 왕복 1만 8천 원')))
    expect('missing' in members.find(one => one.brief.startsWith('안동'))!).toBe(false)
    expect(JSON.stringify(back)).not.toContain('못 찾았어요')
  }, 45_000)
})
