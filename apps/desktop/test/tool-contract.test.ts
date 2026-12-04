import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { desktopTools, evidenceTools, MEMORY_MCP_TOOLS, type AgentTool } from 'core'
import { pageTools } from '../../../packages/core/src/comet-page-tools.js'
import { appLeadJob, appWorld, freezeDate, scratchRoot } from './app-jobs.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

type Final = Record<string, { description: string; args: Record<string, string> }>
const FINAL = JSON.parse(readFileSync(new URL('fixtures/tool-texts.json', import.meta.url), 'utf8')) as Final
const stub = (): never => new Proxy({}, { get: (_t, key) => key === 'then' ? undefined : async () => ({}) }) as never
type Listed = { name: string; description: string; argsSchema?: object; inputSchema?: object }
const tools = new Map<string, Listed>()
let root = ''

const argTexts = (schema: unknown, at = ''): [string, string][] => !schema || typeof schema !== 'object' ? [] : Object.entries(schema).flatMap(([key, value]) =>
  key === 'description' && typeof value === 'string' ? [[at, value] as [string, string]]
    : key === 'properties' && value && typeof value === 'object' ? Object.entries(value).flatMap(([name, inner]) => argTexts(inner, at ? `${at}.${name}` : name))
      : key === 'items' ? argTexts(value, `${at}[]`) : [])
const argsOf = (tool: Listed) => Object.fromEntries(argTexts(tool.argsSchema ?? tool.inputSchema))
const contracted = () => Object.keys(FINAL).filter(name => tools.has(name))

beforeAll(async () => {
  freezeDate()
  root = await scratchRoot('tool-contract')
  const world = await appWorld('claude', root)
  const menu: Listed[] = [...(await appLeadJob(world, { computerUse: true })).job.tools, ...pageTools({}, stub()), ...desktopTools(stub()), ...evidenceTools(stub()), ...(MEMORY_MCP_TOOLS as unknown as Listed[])]
  for (const tool of menu) if (!tools.has(tool.name)) tools.set(tool.name, tool as AgentTool)
}, 120_000)
afterAll(async () => { vi.useRealTimers(); await rm(root, { recursive: true, force: true }) })

describe('tool contract: the descriptions and argument texts of pgen-j\'s tools, measured at today\'s state', () => {
  it('every tool of the contract but the external client\'s own four and the removed team_status is built here', () => {
    expect(Object.keys(FINAL).filter(name => !tools.has(name))).toEqual(['team_status', 'engram_keep', 'engram_begin', 'engram_finish', 'engram_routine'])
  })

  it('today the descriptions differ from Appendix A for every tool the plan rewrites, and some are over 220', () => {
    const differ = contracted().filter(name => tools.get(name)!.description !== FINAL[name]!.description)
    expect(differ).toEqual(contracted().filter(name => !['wait_for', 'file_create_workbook', 'engram_search'].includes(name)))
    expect(contracted().filter(name => tools.get(name)!.description.length > 220)).toEqual(['press', 'type_text', 'scroll', 'list_apps', 'permission_state', 'system_volume', 'desk_activity', 'notifications', 'standing_approvals', 'read_live_document', 'edit_live_document', 'compose_live_document', 'preferences', 'task_plan', 'run_procedure', 'render_file', 'verify', 'capture_evidence', 'upload_file', 'teammate_settings', 'engram_trace', 'engram_brief', 'engram_alias', 'engram_capture', 'engram_context'])
  })

  it('today\'s argument texts that differ from Appendix A', () => {
    const differ = contracted().filter(name => JSON.stringify(argsOf(tools.get(name)!)) !== JSON.stringify(FINAL[name]!.args))
    expect(differ).toEqual(['verify', 'wait_for', 'capture_evidence', 'file_create_workbook', 'engram_trace', 'engram_search'])
  })
})
