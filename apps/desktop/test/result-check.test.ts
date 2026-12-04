import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileWorkTools, officeTools, runToolSession, workbookTool, type AgentTool, type Engine, type EngineCwd, type ToolSessionJob } from 'core'

let root: string
beforeEach(async () => { await mkdir('tmp', { recursive: true }); root = await mkdtemp(resolve('tmp/build-verifies-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

type Call = { tool: string; args: Record<string, unknown> }
async function session(tools: AgentTool[], calls: Call[], answer: string) {
  const seen: string[] = []
  let sessions = 0
  const engine = { desktopToolIsolation: true, runTools: async (job: ToolSessionJob) => {
    sessions++
    for (const call of calls) seen.push(String(await job.tools.find(tool => tool.name === call.tool)!.run(call.args)))
    job.onToken?.(answer)
    return { answer }
  } } as unknown as Engine
  const result = await runToolSession({ engine, workdir: root as EngineCwd, tools }, '분기 실적 자료 만들어줘')
  return { seen, sessions, answer: result.answer }
}

it('a deck build that does not read clean returns its findings to the lead as the tool result and builds nothing, a clean one returns what it checked, and the lead\'s answer is kept as written', async () => {
  const built: unknown[] = []
  const tools = officeTools({ run: async (op, args) => { built.push([op, args]); return { saved: true, path: 'C:/Users/me/Documents/deck.pptx' } } })
  const blank = { slides: [{ title: '분기 실적' }, { title: '핵심 지표', bullets: ['매출 [수치 입력]', '영업이익 12억 원'] }] }
  const fixed = { slides: [{ title: '분기 실적' }, { title: '핵심 지표', bullets: ['매출 48억 원', '영업이익 12억 원'] }] }
  const { seen, sessions, answer } = await session(tools, [{ tool: 'ppt_build', args: blank }, { tool: 'ppt_build', args: fixed }], '분기 실적 슬라이드 2장 만들었어요.')
  expect(seen[0]).toContain('The deck does not read clean yet, so nothing was built')
  expect(seen[0]).toContain('slide 2')
  expect(built).toHaveLength(1)
  expect(seen[1]).toContain('Checked before it was built and passed: 2 slides')
  expect(sessions).toBe(1)
  expect(answer).toBe('분기 실적 슬라이드 2장 만들었어요.')
})

it('a table copy with a broken row is refused with its row and column, and a workbook build returns what it verified, both as the lead\'s tool results', async () => {
  const directory = join(root, 'outputs')
  const tools = [...fileWorkTools({ directory, approveRead: async () => true }), workbookTool(directory)]
  const { seen, sessions } = await session(tools, [
    { tool: 'file_create_copy', args: { name: '거래처.csv', content: '이름,금액\n"가나상사,1200\n다라상사,800\n' } },
    { tool: 'file_create_workbook', args: { name: '거래처.xlsx', sheets: [{ sheet: '거래처', rows: [['이름', '금액'], ['가나상사', 1200], ['다라상사', 800]] }] } },
  ], '거래처 표를 엑셀로 만들었어요.')
  expect(seen[0]).toMatch(/row \d+, column \d+/)
  expect(seen[0]).toContain('No output was written.')
  expect(seen[1]).toContain('File bytes and serialized cell values/formulas verified')
  expect(sessions).toBe(1)
})
