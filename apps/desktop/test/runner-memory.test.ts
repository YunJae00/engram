import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REMEMBER_SCHEMA, type Engine, type EngineJobInput, type ToolSessionJob } from 'core'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { type CaseRun } from '../src/main/runner.js'
import { runCases } from './helpers/run-cases.js'

const scratch: string[] = []
const temp = async () => { const root = join(process.cwd(), 'tmp'); await mkdir(root, { recursive: true }); const dir = await mkdtemp(join(root, 'runner-memory-')); scratch.push(dir); return dir }
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const engineWith = (leads: ToolSessionJob[], remembered: (job: EngineJobInput) => string): Engine => ({
  id: 'mock',
  desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* (job: EngineJobInput) { yield { type: 'result', text: job.jsonSchema === REMEMBER_SCHEMA ? remembered(job) : '' } },
  runTools: async (job: ToolSessionJob) => { leads.push(job); return { answer: '알겠어요.' } },
}) as unknown as Engine

describe('the runner reaches memory across threads', () => {
  it('seeds kept facts in the person\'s store and the bot\'s, old shape and new, and reports them as kept', async () => {
    const leads: ToolSessionJob[] = []
    let seen: CaseRun | undefined
    const [row] = await runCases([{
      id: 'florist',
      kept: [{ text: '꽃 배달은 화요일과 금요일에만 해', kind: 'how', days: 70 }, { text: '꽃집 이름은 들꽃방이야', days: 3 }, { text: '장미 주문은 오전에 넣어', kind: 'project', days: 1, bot: true }],
      ask: () => '배달 언제 돼?',
      grade: run => { seen = run; return {} },
    }], engineWith(leads, () => ''), { out: await temp(), workers: 1, deadlineMs: 20_000 })
    expect(row!.error).toBeUndefined()
    expect(seen!.kept.sort()).toEqual(['꽃 배달은 화요일과 금요일에만 해', '꽃집 이름은 들꽃방이야', '장미 주문은 오전에 넣어'].sort())
    expect(leads.at(-1)!.prompt).toContain('- (2026-')
    expect(leads.at(-1)!.prompt).toContain('꽃 배달은 화요일과 금요일에만 해')
  }, 30_000)

  it('a new-room case keeps what the after-turn call gave for each earlier turn and starts the ask with no earlier messages', async () => {
    const leads: ToolSessionJob[] = []
    const reply = (job: EngineJobInput) => JSON.stringify({ facts: job.prompt.includes('도매상은') ? [{ scope: 'everyone', kind: 'profile', text: '꽃 도매상은 양재 화훼공판장이야' }] : [], outdated: [] })
    let seen: CaseRun | undefined
    await runCases([{
      id: 'wholesale',
      before: ['꽃 도매상은 양재 화훼공판장이야'],
      newRoom: true,
      ask: () => '도매상 어디였지?',
      grade: run => { seen = run; return {} },
    }], engineWith(leads, reply), { out: await temp(), workers: 1, deadlineMs: 30_000 })
    expect(seen!.kept).toEqual(['꽃 도매상은 양재 화훼공판장이야'])
    const ask = leads.at(-1)!
    expect(`${ask.opening ?? ''}${JSON.stringify(ask.history ?? [])}`).not.toContain('양재')
    expect(seen!.thread.map(row => row.text)).not.toContain('꽃 도매상은 양재 화훼공판장이야')
  }, 40_000)
})
