import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { continuationPrompt, HANDED_BACK, type DelegatedTask, type Engine, type TeamMember, type ToolSessionJob } from 'core'
import { answer, KOREAN_THREAD, openWorld } from '../src/main/answer.js'
import { appLeadJob, appWorld, scratchRoot } from './app-jobs.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const scratch: string[] = []
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), 'app-step-input-')); scratch.push(dir); return dir }
const count = (text: string, piece: string) => text.split(piece).length - 1
const seenBy = (job: ToolSessionJob): string => [job.system, job.opening ?? '', job.prompt].join('\n')

const ITEMS = {
  north: { text: '북쪽 창고 재고: 접이식 의자 42개, 2주 전 실사', sources: ['https://stock.example.kr/north'] },
  south: { text: '남쪽 창고 재고: 접이식 의자 17개, 지난달 실사', sources: ['https://stock.example.kr/south'] },
}
const part = (id: string, topic: string, item: { text: string; sources: string[] }): TeamMember => ({
  id, parentId: null, depth: 0, role: '재고담당', brief: `${topic} 창고 의자 재고 세기`, topic, botId: 'b-stock', background: true,
  state: 'released', handBack: { items: [item], status: 'partial' }, result: item.text, sources: item.sources,
  sessionKey: `team-t-${id}`, hiredAt: '2026-03-02T01:00:00.000Z', finishedAt: '2026-03-02T01:01:00.000Z',
})
const job = (botId: string): DelegatedTask => ({
  id: 't-stock', goal: '두 창고 접이식 의자 재고 세어서 알려줘', botId, state: 'running', turns: 1,
  createdAt: '2026-03-02T01:00:00.000Z', updatedAt: '2026-03-02T01:01:00.000Z', approvals: [], log: [],
  team: { members: [part('m1', '북쪽', ITEMS.north), part('m2', '남쪽', ITEMS.south)], ask: '두 창고 접이식 의자 재고', hires: 1, maxHires: 6, maxDepth: 2, big: false },
}) as unknown as DelegatedTask
const HISTORY = [{ role: 'user' as const, text: '두 창고 접이식 의자 재고 세어서 알려줘' }, { role: 'assistant' as const, text: '재고담당한테 두 창고 나눠 맡겼어요.' }]
const scripted = (jobs: ToolSessionJob[]): Engine => ({
  id: 'mock', desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (sent: ToolSessionJob) => { jobs.push(sent); return { answer: '두 창고 합쳐 59개예요.' } },
}) as unknown as Engine

describe('a step the app starts gets one copy of what it works from, and the thread\'s language', () => {
  it('the app\'s result step sees each hand-back once, inside the one result card, never as a second raw copy', async () => {
    const root = await scratchRoot('app-step-input')
    scratch.push(root)
    const world = await appWorld('claude', root)
    const { job: sent } = await appLeadJob(world, { report: job(world.bot.id), history: HISTORY })
    const seen = seenBy(sent)
    for (const item of Object.values(ITEMS)) {
      expect(count(seen, item.text)).toBe(1)
      expect(count(seen, item.sources[0]!)).toBe(1)
    }
    expect(count(seen, HANDED_BACK)).toBe(1)
    expect(seen).not.toContain('"reports"')
    expect(sent.prompt).toContain(KOREAN_THREAD)
  }, 60_000)

  it('a single finding still gets the same result instruction without a format explanation', async () => {
    const root = await scratchRoot('app-step-single')
    scratch.push(root)
    const world = await appWorld('claude', root)
    const task = job(world.bot.id)
    task.goal = '북쪽 창고 의자 재고 확인해줘'
    task.team!.ask = task.goal
    task.team!.members = [part('m1', '북쪽', ITEMS.north)]
    const { job: sent } = await appLeadJob(world, { report: task, history: [{ role: 'user', text: task.goal }] })
    expect(count(seenBy(sent), HANDED_BACK)).toBe(1)
    expect(sent.prompt).toContain(ITEMS.north.text)
    expect(HANDED_BACK).toContain('Never mention internal work units, formatting choices or omitted sections.')
  }, 60_000)

  it('every kind of step the app starts, through the entry the app and the runner share, holds each part once and the thread\'s language', async () => {
    const jobs: ToolSessionJob[] = []
    const world = { ...await openWorld(await temp(), scripted(jobs)), history: HISTORY }
    const reasons = ['report', 'restart', 'limit', 'answer', 'approved'] as const
    for (const reason of reasons) await answer(world, continuationPrompt(job(world.botId), reason), { internal: true, tools: [] })
    expect(jobs).toHaveLength(reasons.length)
    jobs.forEach((sent, at) => {
      const seen = seenBy(sent)
      expect(sent.prompt).toContain(KOREAN_THREAD)
      for (const item of Object.values(ITEMS)) expect(count(seen, item.text)).toBe(reasons[at] === 'report' ? 1 : count(continuationPrompt(job(world.botId), reasons[at]!), item.text))
      expect(count(seen, HANDED_BACK)).toBe(reasons[at] === 'report' ? 1 : 0)
    })
  })
})
