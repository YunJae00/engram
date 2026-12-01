import { readFileSync, existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { runComet, takesCompanyLane, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { answer, openWorld } from '../src/main/answer.js'
import { judged, JUDGED, openRuleLines } from '../../../packages/core/test/rules.js'

const ipc = readFileSync(fileURLToPath(new URL('../src/main/ipc.ts', import.meta.url)), 'utf8')
const team = { staff: ['지민', '서연', '도윤'], chief: true }

it('stack-8: a slide title for a teammate goes to the team lane, and no slide or remember ask is answered by the host', () => {
  const toTeammate = '지민한테 3번 슬라이드 제목 바꾸라고 해'
  expect(takesCompanyLane(toTeammate, team)).toBe(true)
  expect(takesCompanyLane('지민한테 3번 슬라이드 제목 바꿔달라고 해', team)).toBe(true)
  expect(takesCompanyLane('민호한테 늦는다고 해', team)).toBe(false)
  expect(readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')).not.toMatch(/slideTitleFix|plainKeep|keepAsk/)
})

it('stack-8: light effort is the team lane\'s own step only; a deck build, a deck cut and a lookup on the desk get the same call as any ask', async () => {
  expect(ipc).toContain("...(company ? { role: 'deep' as const, ...(turn?.report ? {} : { light: true }) } : {}),")
  expect(ipc.match(/light: true/g)).toHaveLength(1)
  expect(readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')).not.toMatch(/light: true|modelHint/)
  const dir = await mkdtemp(join(tmpdir(), 'stack8-'))
  try {
    const jobs: { tools: string[]; modelHint?: string; effort?: string }[] = []
    const engine = { id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { jobs.push({ tools: job.tools.map(tool => tool.name), ...(job.modelHint ? { modelHint: job.modelHint } : {}), ...(job.effort ? { effort: job.effort } : {}) }); return { answer: '했어요.' } } } as unknown as Engine
    const tools = ['ppt_build', 'file_read', 'file_edit_package', 'search_web'].map((name): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, run: async () => 'ok' }))
    for (const ask of ['다음 분기 채용 계획 PPT 4장 만들어줘', '그 덱에서 부록 슬라이드는 지워줘', '엔비디아 오늘 주가 알려줘'])
      await answer(await openWorld(dir, engine), ask, { tools })
    expect(jobs).toHaveLength(3)
    for (const job of jobs) expect(job).toEqual({ tools: ['ppt_build', 'file_read', 'file_edit_package', 'search_web', 'escalate'] })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('stack-8 (c8c run D1): a Han shorthand in a note summary is the model\'s to avoid by rule; what it writes is posted as written, shorthand or not', async () => {
  for (const draft of ['신규 온보딩 화면 시안 확정 (B안 선호 의견 多)', '多 and 少']) {
    const result = await runComet({ engine: { id: 'claude', runTools: async () => ({ answer: draft }) } as unknown as Engine, workdir: '.' as never, tools: [] }, '회의 메모 한 줄로 정리해줘', { guided: false, role: 'deep' })
    expect(result.answer).toBe(draft)
  }
  expect(judged(SPEAK_RULE, openRuleLines().join('\n'))).toEqual(JUDGED)
  expect(existsSync(new URL('../src/main/desk-lane.ts', import.meta.url))).toBe(false)
  expect(ipc.slice(ipc.indexOf('await begun!.run({'), ipc.indexOf('afterAnswer = async () => {')).match(/result\.answer = \w+/g)).toBeNull()
})
