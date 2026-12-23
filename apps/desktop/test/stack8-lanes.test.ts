import { readFileSync, existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { createBot, runBot, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { answer, openWorld, worldTools } from '../src/main/answer.js'
import { ownWork } from './helpers/own-work.js'
import { judged, JUDGED, openRuleLines } from '../../../packages/core/test/rules.js'

const ipc = readFileSync(fileURLToPath(new URL('../src/main/ipc.ts', import.meta.url)), 'utf8')

it('stack-8: a slide title for a teammate and a word to someone outside get the same menu with the team tool on it; no wording picks a lane and no slide or remember ask is answered by the host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stack8-menu-'))
  try {
    const world = await openWorld(dir, { id: 'claude' } as unknown as Engine)
    for (const name of ['지민', '서연', '도윤']) await createBot(world.paths, { name })
    const menus = ['지민한테 3번 슬라이드 제목 바꾸라고 해', '민호한테 늦는다고 해', '등대 카페 메뉴판 사진 정리해줘'].map(ask => worldTools(world, ask).map(tool => tool.name))
    expect(menus[0]).toEqual(expect.arrayContaining(['team', 'schedule']))
    expect(new Set(menus.map(menu => menu.join()))).toHaveLength(1)
  } finally { await rm(dir, { recursive: true, force: true }) }
  expect(ipc).not.toMatch(/takesCompanyLane|COMPANY_LANE_TOOLS|companyNote/)
  const planBlocked = new RegExp(/const PLAN_BLOCKED = \/(.+)\/\n/.exec(readFileSync(new URL('../src/main/tool-kit.ts', import.meta.url), 'utf8'))![1]!)
  expect(['team', 'keep_in_mind'].map(name => planBlocked.test(name))).toEqual([true, true])
  expect(['teammate_settings', 'schedule', 'search_web'].map(name => planBlocked.test(name))).toEqual([false, false, false])
  expect(readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')).not.toMatch(/slideTitleFix|plainKeep|keepAsk/)
})

it('stack-8: no chat turn asks for light effort or picks a model; the result step is a lead step like any other, and a deck build, a deck cut and a lookup on the desk get the same chat menu with build on the small tier', async () => {
  expect(ipc).not.toMatch(/role: 'deep'|reportTurn \? \{ role/)
  expect(ipc).not.toMatch(/light: true/)
  expect(readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')).not.toMatch(/light: true|modelHint/)
  const dir = await mkdtemp(join(tmpdir(), 'stack8-'))
  try {
    const jobs: { tools: string[]; tier?: string; effort?: string }[] = []
    const engine = { id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { jobs.push({ tools: job.tools.map(tool => tool.name), ...(job.tier ? { tier: job.tier } : {}), ...(job.effort ? { effort: job.effort } : {}) }); return { answer: '했어요.' } } } as unknown as Engine
    const tools = ['ppt_build', 'file_read', 'file_edit_package', 'search_web'].map((name): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: !['file_read', 'search_web'].includes(name), run: async () => 'ok' }))
    for (const ask of ['다음 분기 채용 계획 PPT 4장 만들어줘', '그 덱에서 부록 슬라이드는 지워줘', '엔비디아 오늘 주가 알려줘']) {
      const world = await openWorld(dir, engine), { build } = await ownWork(world, ask, tools)
      await answer(world, ask, { tools: [...tools, build] })
    }
    expect(jobs).toHaveLength(3)
    for (const job of jobs) expect(job).toEqual({ tools: ['file_read', 'search_web', 'build'], tier: 'small' })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('stack-8 (c8c run D1): a Han shorthand in a note summary is the model\'s to avoid by rule; what it writes is posted as written, shorthand or not', async () => {
  for (const draft of ['신규 온보딩 화면 시안 확정 (B안 선호 의견 多)', '多 and 少']) {
    const result = await runBot({ engine: { id: 'claude', runTools: async () => ({ answer: draft }) } as unknown as Engine, workdir: '.' as never, tools: [] }, '회의 메모 한 줄로 정리해줘', { guided: false, role: 'lead' })
    expect(result.answer).toBe(draft)
  }
  expect(judged(SPEAK_RULE, openRuleLines().join('\n'))).toEqual(JUDGED)
  expect(existsSync(new URL('../src/main/desk-lane.ts', import.meta.url))).toBe(false)
  expect(ipc.slice(ipc.indexOf('await begun!.run({'), ipc.indexOf('afterAnswer = async () => {')).match(/result\.answer = \w+/g)).toBeNull()
})
