import './helpers/as-mac.js'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { askOwnerTool, askTeammateTool, calledInTools, checkedSearch, evidenceTools, handBackTool, keepRead, keepSources, skipWalls, timeBoxed, type AgentTool, type TeamMember } from 'core'
import { taskPlan } from '../../../packages/core/src/agent-plan.js'
import { collectionProgress } from '../../../packages/core/src/collection-progress.js'
import { BUILD_TOOL } from '../../../packages/core/src/prompt.js'
import { chatMenu } from '../src/main/tool-kit.js'
import { appWorld, scratchRoot } from './app-jobs.js'
import { fakeClockEach } from './helpers/fake-clock.js'
fakeClockEach()
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const READ_ONLY = [
  'app_read', 'app_text', 'desk_activity', 'excel_read', 'excel_workbooks', 'file_read', 'file_read_package', 'file_read_workbook', 'find_files',
  'find_procedure', 'find_skills', 'hover', 'list_apps', 'list_windows', 'look', 'look_desktop', 'notifications', 'open_page', 'open_skill',
  'outlook_calendar', 'outlook_mail', 'outlook_read', 'permission_state', 'ppt_read', 'read_attachment', 'read_desktop', 'read_live_document',
  'read_note', 'read_open_page', 'reveal', 'scroll', 'search_chats', 'search_memory', 'search_web', 'verify', 'wait_for', 'word_read', 'work_calculate',
]
const declared = (tool: AgentTool): boolean => tool.effect === 'read' || tool.effect === 'act'
const undeclared = (tools: readonly AgentTool[]): string[] => tools.filter(tool => !declared(tool)).map(tool => tool.name)
const attachment: AgentTool = { name: 'read_attachment', effect: 'read', acts: false, description: '', argsSchema: {}, run: async () => '' }
const member = { id: 'm1', role: '다온', brief: '첫 배 시간', lookup: true } as unknown as TeamMember

it('every tool the app registers on either engine declares its effect, and only the listed ones are read-only', async () => {
  const root = await scratchRoot('tool-effect')
  for (const engineId of ['claude', 'codex'] as const) {
    const app = await appWorld(engineId, join(root, engineId))
    const full = await app.toolSet({ channel: app.channel, native: undefined, attachments: { context: '', paths: [], evidencePaths: [], tools: [attachment] }, primary: true })
    const part = await app.toolSet({ channel: `${app.channel}~team-m1`, native: undefined, attachments: { context: '', paths: [], evidencePaths: [], tools: [] }, primary: false })
    expect(full.length, engineId).toBeGreaterThan(80)
    expect(undeclared([...full, ...part]), engineId).toEqual([])
    expect(full.filter(tool => tool.effect === 'read').map(tool => tool.name).sort(), engineId).toEqual(READ_ONLY)
    expect(part.filter(tool => tool.effect === 'read').map(tool => tool.name).filter(name => !READ_ONLY.includes(name)), engineId).toEqual(['read_pages'])
    expect(undeclared(chatMenu(full)), engineId).toEqual([])
    expect(undeclared(calledInTools(full)), engineId).toEqual([])
  }
}, 60_000)

it('the tools added outside the app menu declare theirs: a part\'s hand-back and teammate ask, the friend answer step, the build hand-over, the session\'s own and the evidence tools', () => {
  const extra: AgentTool[] = [
    handBackTool(member, () => 10_000, () => undefined), askTeammateTool({ ask: async () => '' }),
    askOwnerTool({ ask: async () => 'approve' } as unknown as Parameters<typeof askOwnerTool>[0]),
    { ...BUILD_TOOL, run: async () => '' }, taskPlan([]).tool, collectionProgress([]).tool,
    ...evidenceTools({} as Parameters<typeof evidenceTools>[0]),
  ]
  expect(undeclared(extra)).toEqual([])
  expect(Object.fromEntries(extra.map(tool => [tool.name, tool.effect]))).toEqual({
    hand_back: 'read', ask_teammate: 'act', ask_owner: 'act', build: 'act', task_plan: 'read', collect_results: 'read',
    wait_for: 'read', verify: 'read', capture_evidence: 'act', upload_file: 'act',
  })
})

it('a wrapper keeps the effect the tool declared', () => {
  for (const effect of ['read', 'act'] as const) {
    const tool: AgentTool = { name: 'search_web', effect, description: '', argsSchema: {}, run: async () => '' }
    const wrapped = [timeBoxed(tool, () => 10_000), skipWalls(tool), keepSources(tool, new Set()), keepRead(tool, []), checkedSearch(tool, { ask: () => '', due: () => 0 })]
    expect(wrapped.map(one => one.effect)).toEqual(wrapped.map(() => effect))
  }
})

it('a tool that declares no effect does not compile, apart from the two defined in the approval files that may not change', async () => {
  const ts = createRequire(fileURLToPath(new URL('../../../package.json', import.meta.url)))('typescript') as typeof import('typescript')
  const dir = mkdtempSync(join(await scratchRoot('tool-effect-types'), 'probe-'))
  const source = fileURLToPath(new URL('../../../packages/core/src/agent-loop.ts', import.meta.url))
  const problems = (fields: string): number => {
    const file = join(dir, `probe-${fields.length}-${fields.replace(/\W+/g, '').slice(0, 40)}.ts`)
    writeFileSync(file, `import type { AgentTool } from ${JSON.stringify(source)}\nexport const tool: AgentTool = { ${fields} description: '', argsSchema: {}, run: async () => '' }\n`)
    const program = ts.createProgram([file], { strict: true, noEmit: true, skipLibCheck: true, types: [], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true })
    return ts.getPreEmitDiagnostics(program, program.getSourceFile(file)).length
  }
  expect(problems("name: 'save_summary', effect: 'read',")).toBe(0)
  expect(problems("name: 'save_summary', effect: 'act',")).toBe(0)
  expect(problems("name: 'save_summary',")).toBeGreaterThan(0)
  expect(problems("name: 'ask_teammate',")).toBeGreaterThan(0)
  expect(problems("name: 'save_summary', effect: 'sometimes',")).toBeGreaterThan(0)
  expect(problems("name: 'save_summary', effect: undefined,")).toBeGreaterThan(0)
  expect(problems("name: 'standing_approvals',")).toBe(0)
  expect(problems("name: 'permission_state',")).toBe(0)
}, 120_000)
