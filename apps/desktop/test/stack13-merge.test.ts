import { mkdir, mkdtemp } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBot, createTask, LOOKUP_TOOLS, TEAM_ANSWER_MS, updateTask, WORK_REPLY_RULE, type AgentTool, type VaultPaths } from 'core'
import type { ToolSessionJob } from '../../../packages/core/src/engine/types.js'
import { CHOICE_RULE } from '../../../packages/core/src/prompt.js'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { assigned } from './assigned.js'
import { updateBot } from 'core/src/bots'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const vault = async (tag: string): Promise<VaultPaths> => { await mkdir(temporary, { recursive: true }); return { cache: join(await mkdtemp(join(temporary, `engram-stack13-${tag}-`)), '.engram') } as unknown as VaultPaths }
const src = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
const stub = (name: string, run: AgentTool['run'] = async () => ''): AgentTool => ({ name, description: name, argsSchema: {}, run })

describe('stack-13 merge: prompt selection reaches a lookup teammate', () => {
  it('a named lookup teammate run by c13a\'s runner is sent the lookup rule set (measured on the real session builder)', async () => {
    const paths = await vault('prompt')
    for (const name of ['엔그램', '하람']) await updateBot(paths, (await createBot(paths, { name })).id, name === '엔그램' ? {} : { label: '팀원' })
    const created = await createTask(paths, '이번 주 수원 마라톤 소식 알아봐줘', 'b1')
    await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
    const jobs: ToolSessionJob[] = []
    const engine = { id: 'claude', desktopToolIsolation: true, runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: '수원 마라톤이 11월 22일에 열려요. https://run.example/1' } } } as unknown as TurnKit['engine']
    const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined })
    const menu = [...LOOKUP_TOOLS, 'collect_results', 'file_create_copy', 'page_steps'].map(name => stub(name, async () => name === 'search_web' ? 'results for "수원 마라톤" at https://search.example/?q=1:\n- 수원 마라톤 — https://run.example/1 — 11월 22일' : ''))
    const kit: TurnKit = { engine, workdir: '/tmp' as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), ...menu] }
    await team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '이번 주 수원 마라톤 소식 알아봐줘', parts: [{ who: '하람', brief: '이번 주 수원 마라톤 소식 조사' }] }, { task: '' })
    await vi.waitFor(() => expect(jobs.length).toBeGreaterThan(0))
    const first = jobs[0]!, chars = first.system.length + first.prompt.length
    console.log(`[stack13] lookup teammate prompt: system ${first.system.length} + prompt ${first.prompt.length} = ${chars} chars`)
    expect(first.system).not.toContain('Before the final answer after browser work')
    expect(first.system).not.toContain(WORK_REPLY_RULE)
    expect(first.system).not.toContain(CHOICE_RULE)
    expect(first.system).not.toContain('file_create_copy')
    expect(first.prompt).not.toContain('```replies')
    expect(first.system.length).toBeLessThan(15_000)
    await team.stop('bot-b1')
  })
})

describe('stack-13 merge: one clock for the anonymous helpers\' hand-over', () => {
  const handOver = async (createdAgoMs: number) => {
    const paths = await vault('clock')
    const created = await createTask(paths, '통영 음악제, 목포 요트 대회 일정 각각 알아봐', 'b1')
    await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1; t.createdAt = new Date(Date.now() - createdAgoMs).toISOString() })
    const calls: string[] = [], quick: string[] = []
    const fetched = vi.spyOn(globalThis, 'fetch')
    const run: NonNullable<Parameters<typeof teamRunner>[0]['run']> = async (deps, prompt, options = {}) => {
      calls.push(prompt.slice(0, 20)); options.onStart?.()
      const which = prompt.includes('Your part:\n통영 음악제') ? '통영 음악제는 4월 5일까지 열려요 https://gone.example/festival' : '목포 요트 대회는 5월 17일이에요 https://sail.example/1'
      await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [{ text: which, sources: [which.split(' ').at(-1)!] }], status: 'done' }, { task: '' })
      return { answer: '', steps: [], fellBack: false }
    }
    const engine = { id: 'claude', quick: async (prompt: string) => { quick.push(prompt); return undefined } } as unknown as TurnKit['engine']
    const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
    const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => team.tools(lane, kit, () => undefined) }
    const began = Date.now()
    const members = await assigned(paths, team, kit, created.id, [{ brief: '통영 음악제 일정' }, { brief: '목포 요트 대회 일정' }])
    const asked = fetched.mock.calls.length
    fetched.mockRestore()
    return { members, took: Date.now() - began, calls, quick, asked }
  }

  it('with time left, a helper\'s cited page is handed over as the helper wrote it: the host asks no address, adds no model round and no quick call', async () => {
    const r = await handOver(0)
    expect(r.asked).toBe(0)
    expect(r.members[0]!.result).toBe('통영 음악제는 4월 5일까지 열려요 https://gone.example/festival')
    expect(r.calls).toHaveLength(2)
    expect(r.quick).toEqual([])
  })

  it('past the task\'s deadline the hand-over is just as quick, with the same words and the same two model runs', async () => {
    const r = await handOver(TEAM_ANSWER_MS)
    expect(r.took).toBeLessThan(500)
    expect(r.members[0]!.result).toContain('https://gone.example/festival')
    expect(r.calls).toHaveLength(2)
  })
})

describe('stack-13 merge: no host process sentence on any path', () => {
  it('the templates that wrote who did what, how many, or what fit are gone from team, lone lookup and assign', () => {
    const code = ['../../../packages/core/src/company-tools.ts', '../../../packages/core/src/team-hire-tools.ts', '../src/main/ipc.ts', '../src/main/team-runner.ts'].map(src).join('\n').split('\n').filter(line => !/^\s*(\/\/|\*|\/\*\*)/.test(line)).join('\n')
    for (const gone of ['JOB_VERBS', 'jobForms', 'listShortfall', 'KOREAN_COUNT', '딱 맞는 건', '하나씩 맡아서', 'NEVER_CAME', '못 뽑았어요']) expect(code).not.toContain(gone)
  })
})
