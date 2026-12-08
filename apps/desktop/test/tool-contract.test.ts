import './helpers/as-mac.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { desktopTools, evidenceTools, MEMORY_MCP_TOOLS, sessionShape, type AgentTool, type Engine } from 'core'
import { pageTools } from '../../../packages/core/src/bot-page-tools.js'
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
  const menu: Listed[] = [...(await appLeadJob(world, { computerUse: true })).job.tools, ...sessionShape({ engine: { id: 'claude' } as Engine, tools: await world.toolSet({ channel: world.channel, native: undefined, computerUse: true, attachments: { context: '', paths: [], evidencePaths: [], tools: [] }, primary: true }) }).tools, ...pageTools({}, stub()), ...desktopTools(stub()), ...evidenceTools(stub()), ...(MEMORY_MCP_TOOLS as unknown as Listed[])]
  for (const tool of menu) if (!tools.has(tool.name)) tools.set(tool.name, tool as AgentTool)
}, 120_000)
afterAll(async () => { vi.useRealTimers(); await rm(root, { recursive: true, force: true }) })

const toolNames = () => [...tools.keys(), ...Object.keys(FINAL)]
const otherName = (name: string, text: string) => [...new Set(toolNames())].filter(other => other.includes('_')).find(other => other !== name && new RegExp(`(?<![\\w-])${other}(?![\\w-])`).test(text))

describe('tool contract: every description and argument text of pgen-j\'s tools is its text in Appendix A', () => {
  it('every tool of the contract but the external client\'s own four and the removed team_status is built here', () => {
    expect(Object.keys(FINAL).filter(name => !tools.has(name))).toEqual(['team_status', 'engram_keep', 'engram_begin', 'engram_finish', 'engram_routine'])
  })

  it('each description equals Appendix A byte for byte, at most 220, and names no other tool', () => {
    for (const name of contracted()) {
      const { description } = tools.get(name)!
      expect(description, name).toBe(FINAL[name]!.description)
      expect(description.length, name).toBeLessThanOrEqual(220)
      expect(otherName(name, description), name).toBeUndefined()
    }
  })

  it('each argument text equals Appendix A.2, at most 120, and an argument A.2 does not list has no text', () => {
    for (const name of contracted()) {
      expect(argsOf(tools.get(name)!), name).toEqual(FINAL[name]!.args)
      for (const text of Object.values(FINAL[name]!.args)) expect(text.length, name).toBeLessThanOrEqual(120)
    }
  })

  it('a planted long description, another tool\'s name or an extra argument text is caught', () => {
    expect('x'.repeat(221).length).toBeGreaterThan(220)
    expect(otherName('press', 'Press it, then read_open_page.')).toBe('read_open_page')
    expect(argsOf({ name: 'x', description: '', argsSchema: { properties: { q: { type: 'string', description: 'extra' } } } })).toEqual({ q: 'extra' })
  })
})
