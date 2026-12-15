import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTO_REVIEW, continuationPrompt, createTask, listTasks, updateTask, type AgentTool, type TeamMember, type VaultPaths } from 'core'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: vi.fn() }))
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { assigned } from './assigned.js'
import { fakeClock } from './helpers/fake-clock.js'
import { readCard } from '../../../packages/core/test/result-card.js'

beforeEach(() => { fakeClock() })

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const vault = async (tag: string): Promise<VaultPaths> => { await mkdir(temporary, { recursive: true }); return { cache: join(await mkdtemp(join(temporary, `engram-c17a-${tag}-`)), '.engram') } as unknown as VaultPaths }
const TOWNS = ['목포', '여수', '통영']
const PAGE = (town: string): string => `https://cablecar.example/${encodeURIComponent(town)}`
const tick = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const SAID = (town: string): string => `${town} 케이블카는 대인 왕복 2만 3천 원이에요. [${town} 케이블카](${PAGE(town)}/1)`
const handed = (members: readonly TeamMember[]) => readCard(continuationPrompt({ id: 'job', goal: '', botId: 'lead', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: [...members], hires: members.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')).parts
const results = (query: string, rows: string[]): string => [`results for "${query}" at https://search.example/?q=${encodeURIComponent(query)}:`, ...rows].join('\n')

async function lane(tag: string, opts: { searchMs: number; modelMs: number }) {
  const paths = await vault(tag), ask = '목포 여수 통영 케이블카 요금 비교해줘'
  const created = await createTask(paths, ask, 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const since = Date.now(), searches: { town: string; at: number; query: string }[] = [], quick: string[] = [], models: string[] = []
  const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, acts: false, run: async args => {
    const q = String(args['query']), town = TOWNS.find(one => q.includes(one)) ?? '목포', n = searches.length
    searches.push({ town, at: Date.now() - since, query: q }); await tick(opts.searchMs)
    return results(q, [`- ${town} 케이블카 소식 ${n} — https://news.example/${n} — ${town} 관광 이야기 — 11월 2일`, `- ${town} 케이블카 요금 안내 ${n} — ${PAGE(town)}/${n} — 대인 왕복 2만 3천 원 — 11월 20일`])
  } }
  const run: Run = async (deps, prompt, options = {}) => {
    options.onStart?.(); models.push(prompt.slice(0, 20))
    const part = prompt.split('Your part:\n')[1]?.split('\n')[0] ?? '', town = TOWNS.find(name => part.includes(name)) ?? '목포'
    const tool = deps.tools?.find(t => t.name === 'search_web')
    if (tool) await tool.run({ query: `${town} 케이블카 요금` }, { task: prompt, ...(options.signal ? { signal: options.signal } : {}) })
    await tick(opts.modelMs)
    if (options.signal?.aborted) throw new Error('aborted')
    await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [{ text: SAID(town), sources: [`${PAGE(town)}/1`] }], status: 'done' }, { task: '' })
    return { answer: '', steps: [], fellBack: false }
  }
  const engine = { id: 'claude', quick: async (prompt: string) => { quick.push(prompt); return '' } } as unknown as TurnKit['engine']
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
  const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => ask, toolsFor: async one => [...team.tools(one, kit, () => undefined), search] }
  const job = () => assigned(paths, team, kit, created.id, TOWNS.map(town => ({ brief: `${town} 케이블카 대인 왕복 요금` })))
  return { paths, job, since, searches, quick, models, assign: team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')! }
}
const own = (town: string) => `${town} 케이블카 요금`

describe('c17a (B): one due for helpers on the merge path', () => {
  it('3-part split: each part searches once on its own with no search run for it, the one result gets every part\'s own sentence and page before 35 s, and nothing is written for it', async () => {
    const { job, paths, since, searches, quick, models, assign } = await lane('due', { searchMs: 1500, modelMs: 5000 })
    const members = await job()
    const took = Date.now() - since
    expect(took).toBeLessThan(35_000)
    for (const town of TOWNS) expect(searches.filter(one => one.query === own(town)), town).toHaveLength(1)
    expect(searches).toHaveLength(3)
    expect(Math.max(...searches.map(one => one.at))).toBeLessThan(4_000)
    expect(quick).toHaveLength(0)
    expect(models).toHaveLength(3)
    expect(members.map(m => [m.state, m.review, m.result])).toEqual(TOWNS.map(town => ['done', { ok: true, note: AUTO_REVIEW }, SAID(town)]))
    const back = handed(members)
    expect(back.map(one => one.result)).toEqual(TOWNS.map(SAID))
    for (const [i, town] of TOWNS.entries()) expect(back[i]!.sources).toEqual([`${PAGE(town)}/1`])
    expect(back).toHaveLength(TOWNS.length)
    expect(assign.closes).toBeUndefined()
    for (const m of (await listTasks(paths))[0]!.team!.members.filter(one => one.lookup)) { expect('proof' in m).toBe(false); expect(m.data).toBeUndefined() }
  }, 45_000)

  it('the page a helper hands back reaches its member; one search each is enough', async () => {
    const { job, paths, searches } = await lane('proof', { searchMs: 20, modelMs: 20 })
    await job()
    const team = (await listTasks(paths))[0]!.team!.members.filter(m => m.lookup)
    for (const town of TOWNS) expect(searches.filter(one => one.query === own(town)), town).toHaveLength(1)
    for (const m of team) {
      expect(m.sources).toEqual([`${PAGE(TOWNS.find(town => m.brief.includes(town))!)}/1`])
      expect('proof' in m || 'missing' in m).toBe(false)
    }
  })
})
