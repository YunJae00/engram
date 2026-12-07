import './helpers/as-mac.js'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { calendarLine, LOOKUP_TOOLS, QUICK_BASE, UTILITY_BASE, createBot, createTask, HAND_OFF_TOOL, HELPER_PERSONA, memberPersona, promptFor, recordFacts, runBot, updateTask, MEMBER_RULE, type AgentTool, type Engine, type NativeTools, type TeamMember, type ToolSessionJob, type VaultPaths } from 'core'
import { updateBot } from '../../../packages/core/src/bots.js'
import { answer, openWorld, worldTools } from '../src/main/answer.js'
import { fitMachine } from '../src/main/runner.js'
import { SessionPool, type SessionSdk } from '../src/main/engine-claude-session.js'
import { startToolServer } from '../src/main/codex-tool-server.js'
import { lookAsHelper } from '../src/main/helper-lanes.js'
import { teamRunner, type TurnKit } from '../src/main/team-runner.js'
import { promptParts, sessionFlags, SPEAK_RULE, whoLine, type Persona, type Self, type SessionFlags } from '../../../packages/core/src/prompt.js'
import { ALWAYS_ON_MENU, pickTools, stepPrompt } from '../../../packages/core/src/agent-prompt.js'
import { botTools, evidenceTools, fileWorkTools, teamTool, workbookTool } from 'core'
import { systemVolumeTool } from '../src/main/desktop-volume.js'
import { permissionStateTool } from '../src/main/desktop-permission-state.js'
import { teammateSettingsTool } from '../src/main/teammate-tools.js'
import { renderTool } from '../src/main/render-file.js'
import { desktopTools } from '../../../packages/core/src/desktop-tools.js'
import { quietDesktopTools } from '../../../packages/core/src/desktop-quiet-tools.js'
import { officeTools } from '../../../packages/core/src/office-tools.js'
import { pageTools } from '../../../packages/core/src/bot-page-tools.js'
import { ANSWER_NOW, withSteer } from '../../../packages/core/src/agent-session.js'
import { rememberPrompt, sortPrompt } from '../../../packages/core/src/bot-memory.js'
import { titleFor } from '../src/main/bot-title.js'
import { appLeadJob, appWorld, scratchRoot, teamJobs } from './app-jobs.js'
import { screenLine } from '../src/main/ipc.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const listed = JSON.parse(readFileSync(new URL('../../../scripts/product-names.json', import.meta.url), 'utf8')) as { hard: string[]; pinned: Record<string, unknown> }
const PRODUCT_NAMES = new RegExp([...listed.hard, ...Object.keys(listed.pinned)].join('|'), 'i')
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8')) as Record<string, unknown>
const parent = fixture('prompts-parent.json') as Record<string, string>
const budget = fixture('prompt-budget.json') as Record<string, { size: number; ceiling: number }>
const pinned = fixture('plan-pinned.json') as { texts: { text: string; replaces: string }[] }
const CEILINGS_BEFORE: Record<string, number> = { 'quick-ko': 1026, 'quick-en': 1038, 'quick-ko-said': 1089, 'lead-runner': 2221, 'lead-runner-tools': 30219, 'teammate-reads-tools': 2271, 'helper-tools': 2412, 'lead-full': 2239, 'lead-bare': 1345, 'lead-lookup': 1657, teammate: 786, 'teammate-live-lookup': 1137, 'teammate-live-writer': 1432, helper: 507, 'fallback-extra-tools': 295, 'app-lead': 2580, 'app-lead-full': 2580, 'app-merge': 5201, 'app-teammate': 1199, 'app-writer': 1525, 'voice-system': 837, 'utility-base': 259, 'session-notes': 302, remember: 1008, sort: 264, title: 160 }
const allowance = (text: string) => pinned.texts.reduce((sum, one) => sum + (text.includes(one.text) && !(one.replaces && text.includes(one.replaces)) ? one.text.length - one.replaces.length : 0), 0)
const repinned = (text: string, before: number) => text.length <= before ? before : text.length - before <= allowance(text) ? text.length : undefined
const keep = fixture('prompt-keep.json') as Record<string, Record<string, number>>
const ORDER = [['lead-bare', 'lead-lookup', 'lead-runner', 'lead-full'], ['helper', 'teammate'], ['teammate', 'teammate-live-lookup'], ['quick-ko', 'lead-bare'], ['quick-en', 'lead-bare'], ['quick-ko-said', 'lead-bare']]
const ENGINES = ['claude', 'codex'] as const
type EngineId = typeof ENGINES[number]

const recorder = (id: EngineId, jobs: ToolSessionJob[]): Engine => ({
  id, desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: '됐어요.' } },
}) as unknown as Engine
const tool = (name: string): AgentTool => ({ name, description: `does ${name}`, argsSchema: { type: 'object', properties: { q: { type: 'string' } } }, run: async () => '' })
const web = ['search_web', 'open_page', 'read_pages', 'search_memory', 'search_chats', 'keep_in_mind', 'schedule', 'offer_study'].map(tool)
const native: NativeTools = { cwd: '/vault/workspace/tasks/bot-1', readRoots: [], workspace: '/vault/workspace', mode: 'once', decide: async () => ({ behavior: 'allow' }) }
const toolText = (tools: readonly { name: string; description: string; argsSchema: object }[]) => tools.map(one => `${one.name}${one.description}${JSON.stringify(one.argsSchema)}`).join('')
const ruleText = (job: ToolSessionJob, task: string) => `${job.system}${job.prompt.replace(calendarLine(), '').replace(`Task: ${task}`, '')}`
const askOf = (key: string) => JSON.parse(parent[key]!.split('\n').pop()!.slice('Request: '.length)) as string
const flagsOf = (names: readonly string[], options: { lookup?: boolean; native?: NativeTools } = {}): SessionFlags => sessionFlags(names.map(name => ({ name })), options)

async function lead(engine: EngineId, task: string, tools: AgentTool[], options: Parameters<typeof runBot>[2]): Promise<ToolSessionJob> {
  const jobs: ToolSessionJob[] = []
  await runBot({ engine: recorder(engine, jobs), workdir: { root: '/tmp/w' } as never, tools }, task, { guided: false, ...options })
  return jobs[0]!
}

const persona = memberPersona({ id: 'member-1', parentId: null, depth: 1, role: 'Haneul', brief: '서울 날씨 찾아줘', lookup: true, state: 'working', sessionKey: 'member-1', hiredAt: '2026-11-26T00:00:00.000Z' })
const scratch: string[] = []
const texts: Record<EngineId, Record<string, string>> = { claude: {}, codex: {} }
const shapes: Record<EngineId, Record<string, { system: string; flags: SessionFlags; menu: string[]; persona?: Persona; self?: Self }>> = { claude: {}, codex: {} }
const held: Record<string, string> = {}
type MenuTool = { name: string; description: string; argsSchema: object }
const runner: { names: string[]; dir: string; lead?: ToolSessionJob; menus: Record<string, MenuTool[]> } = { names: [], dir: '', menus: {} }
const dataOf: string[] = []
const extraNames: (string | undefined)[] = []
const NOT_TEXT = ['lead-runner-tools', 'teammate-reads-tools', 'helper-tools', 'fallback-extra-tools']
const LIVE = ['teammate-live-lookup', 'teammate-live-writer'] as const
const live: Record<EngineId, Record<string, { persona: Persona; member: TeamMember; prompt: string }>> = { claude: {}, codex: {} }

async function measureLive(engine: EngineId): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'prompt-budget-team-'))
  scratch.push(root)
  const paths = { cache: join(root, '.engram') } as unknown as VaultPaths
  const ask = '피그마 새 기능으로 광고 문구 3개'
  const created = await createTask(paths, ask, 'b1')
  await updateTask(paths, created.id, task => { task.state = 'running'; task.turns = 1 })
  await createBot(paths, { name: 'Openus' })
  const haneul = await updateBot(paths, (await createBot(paths, { name: 'Haneul', purpose: 'finds material and gives its sources' })).id, { label: 'research' })
  const bora = await updateBot(paths, (await createBot(paths, { name: 'Bora', purpose: 'writes short copy' })).id, { label: 'copy' })
  await recordFacts(paths, haneul.id, ['looked up meeting-tool prices last week'])
  await recordFacts(paths, bora.id, ['wrote a price notice last week'])
  const seen: { persona: Persona; task: string; job: ToolSessionJob; menu: string[] }[] = []
  const run = async (deps: { tools: AgentTool[] }, prompt: string, options: Record<string, unknown> = {}) => {
    const jobs: ToolSessionJob[] = []
    await runBot({ engine: recorder(engine, jobs), workdir: { root: '/tmp/w' } as never, tools: deps.tools }, prompt, options as never)
    seen.push({ persona: options['persona'] as Persona, task: prompt, job: jobs[0]!, menu: deps.tools.map(one => one.name) })
    if (seen.length === 1) await deps.tools.find(one => one.name === 'hand_back')!.run({ items: [{ text: 'Figma ships auto layout for slides', sources: ['https://figma.example/releases'] }], status: 'done' }, { task: '' })
    return { answer: '', steps: [], fellBack: false }
  }
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run: run as never })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', nativeFor: async () => undefined, toolsFor: async lane => [...team.tools(lane, kit, () => undefined), ...web.slice(0, 3)] }
  await team.tools('bot-b1', kit, () => undefined).find(one => one.name === 'assign')!.run({ ask, parts: [{ who: 'Haneul', brief: '피그마 새 기능 조사' }], then: { who: 'Bora', brief: '광고 문구를 3개 뽑기' } }, { task: '' })
  await vi.waitFor(() => expect(seen.length).toBe(2), { timeout: 20_000 })
  for (const [at, name] of LIVE.entries()) {
    const one = seen[at]!
    const member = { role: at ? 'Bora' : 'Haneul', lookup: true } as TeamMember
    texts[engine][name] = ruleText(one.job, one.task)
    shapes[engine][name] = { system: one.job.system, flags: flagsOf(one.menu, { lookup: true }), menu: one.menu, persona: one.persona }
    live[engine][name] = { persona: one.persona, member, prompt: one.job.prompt }
  }
}

const APP = ['app-lead', 'app-lead-full', 'app-merge', 'app-teammate', 'app-writer'] as const
const ONE_SHOT = ['voice-system', 'utility-base', 'session-notes', 'remember', 'sort', 'title'] as const
const appMenus: Record<string, MenuTool[]> = {}
const identity: Record<string, ToolSessionJob> = {}

async function measureApp(engine: EngineId): Promise<void> {
  const root = await scratchRoot('prompt-budget-app')
  scratch.push(root)
  const normal = (text: string) => text.replaceAll(root, '/w').replace(/(?<=bot-)[0-9a-z]{8}-[0-9a-f]{1,4}\b/g, '00000000-0000')
  const world = await appWorld(engine, root)
  const lead = (await appLeadJob(world)).job, full = (await appLeadJob(world, { computerUse: true })).job
  const team = await teamJobs(world)
  const jobs: Record<typeof APP[number], ToolSessionJob> = {
    'app-lead': lead,
    'app-lead-full': full,
    'app-merge': (await appLeadJob(world, { report: team.task })).job,
    'app-teammate': team.reading,
    'app-writer': team.handed,
  }
  for (const name of APP) texts[engine][name] = normal(`${jobs[name].system}${jobs[name].prompt}`)
  if (engine === 'claude') {
    const mate = await updateBot(world.paths, (await createBot(world.paths, { name: '보람', purpose: 'keeps receipts and monthly spending in order' })).id, { label: 'bookkeeping' })
    const room = { ...world, bot: mate, channel: `bot-${mate.id}` }
    Object.assign(identity, { 'app-lead': lead, 'app-merge': jobs['app-merge'], 'app-mate': (await appLeadJob(room)).job })
    await updateBot(world.paths, mate.id, { name: '한결', purpose: '' })
    identity['app-mate-renamed'] = (await appLeadJob(room)).job
  }
  if (engine === 'claude') Object.assign(appMenus, { app: jobs['app-lead-full'].tools, merge: jobs['app-merge'].tools, reads: team.reading.tools, maker: team.maker.tools })
  const title: string[] = []
  await titleFor({ id: engine, quick: async (prompt: string) => { title.push(prompt); return { text: 'x' } }, run: async function* (job: { prompt: string }) { title.push(job.prompt); yield { type: 'result', text: 'x' } } } as unknown as Engine, { root: '/w' } as never, '', '')
  Object.assign(texts[engine], {
    'voice-system': QUICK_BASE,
    'utility-base': UTILITY_BASE,
    'session-notes': [ANSWER_NOW, withSteer('', [''])].join('\n'),
    remember: rememberPrompt({ user: '', answer: '', previous: '', places: [] }, []),
    sort: sortPrompt(['']),
    title: title[0]!,
  })
}

async function measure(engine: EngineId): Promise<void> {
  const out = texts[engine], shape = shapes[engine]
  for (const [name, key, said] of [['quick-ko', 'ack-ko', []], ['quick-en', 'ack-en', []], ['quick-ko-said', 'ack-ko-said', ['지금 시세 확인할게요.']]] as [string, string, string[]][]) {
    out[name] = QUICK_BASE + promptFor('quick', { message: askOf(key), said }) + toolText([HAND_OFF_TOOL])
    dataOf.push(JSON.stringify(askOf(key)), ...said.map(line => JSON.stringify(line)))
  }
  const dir = await mkdtemp(join(tmpdir(), 'prompt-budget-'))
  scratch.push(dir)
  const jobs: ToolSessionJob[] = []
  const task = '안녕하세요'
  const world = await openWorld(dir, recorder(engine, jobs))
  await fitMachine(world, dir, {}, [], () => undefined)
  await answer(world, task)
  const names = jobs[0]!.tools.map(one => one.name).filter(name => name !== 'collect_results')
  out['lead-runner'] = ruleText(jobs[0]!, task).replaceAll(dir, '/w').replace(/(?<=bot-)[0-9a-z]{8}-[0-9a-f]{1,4}\b/g, '00000000-0000')
  out['lead-runner-tools'] = toolText(jobs[0]!.tools)
  shape['lead-runner'] = { system: jobs[0]!.system, flags: flagsOf(names, { native: jobs[0]!.native! }), menu: jobs[0]!.tools.map(one => one.name), self: { name: 'Openus' } }
  const tools = worldTools(world, task)
  const reads: ToolSessionJob[] = [], helps: ToolSessionJob[] = []
  await runBot({ engine: recorder(engine, reads), workdir: { root: '/tmp/w' } as never, tools: tools.filter(one => LOOKUP_TOOLS.has(one.name)) }, task, { guided: false, role: 'deep', lookup: true, persona })
  await lookAsHelper({ channel: 'bot-1', engine: recorder(engine, helps), workdir: { root: '/tmp/w' } as never, guided: false, toolsFor: async () => tools, onStep: () => {} }, task, 0)
  out['teammate-reads-tools'] = toolText(reads[0]!.tools)
  out['helper-tools'] = toolText(helps[0]!.tools)
  if (engine === 'claude') Object.assign(runner, { names, lead: jobs[0]!, dir, menus: { lead: jobs[0]!.tools, reads: reads[0]!.tools, helper: helps[0]!.tools } })
  const full = await lead(engine, task, jobs[0]!.tools.filter(one => one.name !== 'collect_results') as AgentTool[], { native })
  out['lead-full'] = ruleText(full, task)
  shape['lead-full'] = { system: full.system, flags: flagsOf(names, { native }), menu: full.tools.map(one => one.name) }
  const bare = await lead(engine, task, [], {})
  out['lead-bare'] = ruleText(bare, task)
  shape['lead-bare'] = { system: bare.system, flags: flagsOf([]), menu: [] }
  const lookup = await lead(engine, '도쿄 날씨', web.slice(0, 3), { lookup: true })
  out['lead-lookup'] = ruleText(lookup, '도쿄 날씨')
  shape['lead-lookup'] = { system: lookup.system, flags: flagsOf(web.slice(0, 3).map(one => one.name), { lookup: true }), menu: lookup.tools.map(one => one.name) }
  const teammate = await lead(engine, '서울 날씨 찾아줘', web.slice(0, 3), { role: 'deep', lookup: true, persona })
  out['teammate'] = ruleText(teammate, '서울 날씨 찾아줘')
  shape['teammate'] = { system: teammate.system, flags: flagsOf(web.slice(0, 3).map(one => one.name), { lookup: true }), menu: teammate.tools.map(one => one.name), persona }
  const helper: ToolSessionJob[] = []
  await lookAsHelper({ channel: 'bot-1', engine: recorder(engine, helper), workdir: { root: '/tmp/w' } as never, guided: false, toolsFor: async () => web, onStep: () => {} }, '부산 날씨', 0)
  out['helper'] = ruleText(helper[0]!, '부산 날씨')
  shape['helper'] = { system: helper[0]!.system, flags: flagsOf(helper[0]!.tools.map(one => one.name), { lookup: true }), menu: helper[0]!.tools.map(one => one.name), persona: HELPER_PERSONA }
  const extra = [teamTool({} as VaultPaths, () => undefined), ...botTools({ paths: {} as VaultPaths, retrieve: async () => [] }), systemVolumeTool(), permissionStateTool(() => ({ request: async () => undefined }) as never), teammateSettingsTool({} as VaultPaths, 'bot-1', () => undefined), renderTool({ folder: async () => '', source: async () => '', save: async () => ({ markdownLink: '', path: '', sha256: '', taskPath: '' }), assertActive: () => undefined }), ...fileWorkTools({ directory: '/w', approveRead: async () => false }), workbookTool('/w'), ...evidenceTools({ read: async () => ({}) as never, capture: async () => undefined, upload: async () => undefined })]
  const always = ALWAYS_ON_MENU.map(name => extra.find(one => one.name === name)!)
  const routed = ['search_memory', 'read_note', 'find_procedure', 'propose_note', 'open_page'].map(tool)
  const menu = pickTools([...routed, ...always], [])
  const five = stepPrompt('x', menu.slice(0, 5), []).split('\n')
  out['fallback-extra-tools'] = stepPrompt('x', menu, []).split('\n').filter(line => !five.includes(line)).join('\n')
  extraNames.push(...always.map(one => one?.name))
  if (engine === 'claude') {
    held['lead-turn'] = promptFor('work', { task: '', flags: { desktop: false }, context: { plan: true, firstLine: { pending: true } }, resume: 'step 1 done' }).prompt
    held['lead-lookup-desktop'] = (await lead(engine, '도쿄 날씨', [tool('search_web'), tool('open_app')], { lookup: true })).system
  }
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-26T09:00:00+09:00'))
  for (const engine of ENGINES) { await measure(engine); await measureLive(engine); await measureApp(engine) }
  for (const one of [...ENGINES.map(engine => texts[engine]), held]) for (const [name, text] of Object.entries(one)) one[name] = text.replace(/(?<=, key )[0-9a-f]{8}(?=\])/g, '00000000')
}, 600_000)
afterAll(async () => { vi.useRealTimers(); await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const sizes = (engine: EngineId) => Object.fromEntries(Object.entries(texts[engine]).map(([name, text]) => [name, text.length]))
const over = (measured: Record<string, number>) => Object.keys(budget).filter(name => !(measured[name]! <= budget[name]!.ceiling))
const sentences = (text: string) => text.split(/\n|(?<=[.!?:;])\s+/).map(one => one.trim()).filter(one => one.length >= 25)
const QUOTED_HANGUL = /["“‘'][^"”’'\n]*\p{Script=Hangul}[^"”’'\n]*["”’']/u
const quotedHangul = (text: string) => dataOf.reduce((left, data) => left.split(data).join(''), text).match(QUOTED_HANGUL)?.[0]
const caseFiles = ['step2-cases.mts', 'step3-cases.mts', 'eval-quick-cases.mts'].map(file => readFileSync(new URL(`../scripts/${file}`, import.meta.url), 'utf8'))
const caseIds = [...new Set(caseFiles.flatMap(text => [...text.matchAll(/\bid: '([^']+)'/g)].map(match => match[1]!)))]
const caseRuns = [...new Set(caseFiles.flatMap(text => [...text.matchAll(/\p{Script=Hangul}{6,}/gu)].flatMap(match => Array.from({ length: match[0].length - 5 }, (_, at) => match[0].slice(at, at + 6)))))]
const singleCase = (text: string) => quotedHangul(text) ?? caseIds.find(id => new RegExp(`(?<![\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(text)) ?? caseRuns.find(run => text.includes(run))
const PINNED_EXEMPT: Record<'G2' | 'G3' | 'G4', string[]> = {
  G2: ['app-merge'],
  G3: ['app-merge', 'menu:lead', 'menu:app:app', 'menu:app:merge', 'menu:app:maker'],
  G4: ['page_steps'],
}
const described = fixture('prompt-descriptions.json') as { sizes: Record<string, number[]>; kept: Record<string, string>; final: Record<string, string> }
const descriptions = described.sizes
const MENUS = {
  lead: ['search_memory', 'read_note', 'find_procedure', 'open_skill', 'propose_note', 'propose_edit', 'find_skills', 'read_pages', 'open_page', 'search_web', 'read_open_page', 'ask_person', 'schedule', 'team', 'desk_activity', 'notifications', 'standing_approvals', 'teammate_settings', 'preferences', 'connect', 'use_connector', 'friend', 'keep_in_mind', 'keep_how_to', 'search_chats', 'work_calculate', 'file_read', 'file_create_copy', 'file_read_workbook', 'file_read_package', 'file_edit_package', 'find_files', 'file_create_workbook', 'file_move', 'app_read', 'app_set', 'app_press', 'app_text', 'open_app', 'read_desktop', 'look_desktop', 'desktop_action', 'desktop_sequence', 'read_live_document', 'edit_live_document', 'compose_live_document', 'system_volume', 'permission_state', 'escalate', 'collect_results', 'task_plan'],
  reads: ['search_memory', 'read_note', 'read_pages', 'open_page', 'search_web', 'read_open_page', 'ask_person', 'search_chats'],
  helper: ['search_memory', 'read_note', 'open_skill', 'find_skills', 'read_pages', 'open_page', 'search_web', 'read_open_page', 'search_chats'],
}
const menuTools = () => [...new Map(Object.values(runner.menus).flat().map(one => [one.name, one])).values()]
const everyTool = () => [...new Map([...Object.values(runner.menus), ...Object.values(appMenus)].flat().map(one => [one.name, one])).values()]
const doubled = (text: string) => { const seen = sentences(text); return seen.filter((one, at) => seen.indexOf(one) !== at) }
const argTexts = (schema: unknown): string[] => !schema || typeof schema !== 'object' ? [] : Object.entries(schema).flatMap(([key, value]) => key === 'description' && typeof value === 'string' ? [value] : argTexts(value))

describe('G1: every scenario is exactly its fixture size, under its ceiling, the same on both engines', () => {
  it('every scenario is measured and equals its fixture number', () => {
    expect(Object.keys(texts.claude).sort()).toEqual(Object.keys(budget).sort())
    if (process.env['UPDATE_BUDGET']) {
      for (const [name, size] of Object.entries(sizes('claude'))) budget[name]!.size = size
      writeFileSync(new URL('fixtures/prompt-budget.json', import.meta.url), `${JSON.stringify(budget, null, 2)}\n`)
    }
    expect(sizes('claude')).toEqual(Object.fromEntries(Object.entries(budget).map(([name, { size }]) => [name, size])))
  })

  it('every scenario is at or under its ceiling', () => {
    expect(over(sizes('claude'))).toEqual([])
    expect(over(sizes('codex'))).toEqual([])
  })

  it('the ceilings are the pinned ones, moved only by the growth the plan-pinned texts explain, and scenarios keep their order', () => {
    expect(Object.fromEntries(Object.entries(budget).map(([name, { ceiling }]) => [name, ceiling]))).toEqual(Object.fromEntries(Object.entries(CEILINGS_BEFORE).map(([name, before]) => [name, repinned(texts.claude[name]!, before)])))
    for (const chain of ORDER) for (let at = 1; at < chain.length; at++) expect(texts.claude[chain[at - 1]!]!.length, chain.join(' < ')).toBeLessThan(texts.claude[chain[at]!]!.length)
  })

  it('both engines build the same text, byte for byte, on every scenario', () => {
    for (const name of Object.keys(budget)) expect(texts.codex[name], name).toBe(texts.claude[name])
  })

  it('the always-on fallback tools are measured from their real builders, by the pinned list', () => {
    expect(extraNames.slice(0, ALWAYS_ON_MENU.length)).toEqual([...ALWAYS_ON_MENU])
  })

  it('the teammate is measured with its member persona as its system\'s who and rule, with no speak block', () => {
    expect(texts.claude['teammate']!.startsWith(`${persona.who}\n`)).toBe(true)
    expect(texts.claude['teammate']).toContain(persona.rule)
    expect(texts.claude['teammate']).not.toContain(SPEAK_RULE)
    expect(texts.claude['lead-lookup']).not.toContain(persona.who)
    expect(texts.claude['teammate']!.length).toBeLessThan(texts.claude['lead-lookup']!.length)
  })

  it('a live teammate gets exactly the persona built from its member and its role on the team, and the runner appends nothing to it', () => {
    for (const engine of ENGINES) for (const name of LIVE) {
      const { persona: given, member } = live[engine][name]!
      expect(given, `${engine} ${name}`).toEqual(memberPersona(member, { role: member.role === 'Bora' ? 'copy' : 'research' }))
      expect(texts[engine][name]!.startsWith(`${given.who}\n`), `${engine} ${name}`).toBe(true)
    }
    expect(live.claude['teammate-live-writer']!.persona.rule).toBe(MEMBER_RULE)
  })

  it('one extra character in any scenario is over its ceiling only when it sits on it, and always off its fixture size', () => {
    for (const name of Object.keys(budget)) {
      const grown = Object.fromEntries(Object.entries(texts.claude).map(([one, text]) => [one, (one === name ? `${text}x` : text).length]))
      expect(over(grown), name).toEqual(budget[name]!.ceiling === texts.claude[name]!.length ? [name] : [])
      expect(grown[name], name).not.toBe(budget[name]!.size)
    }
  })
})

describe('plan-pinned texts move a ceiling by exactly their own growth', () => {
  it('each declared text is in an assembled scenario and the text it replaces is in none', () => {
    for (const { text, replaces } of pinned.texts) {
      expect(Object.values(texts.claude).some(one => one.includes(text)), text).toBe(true)
      if (replaces) expect(Object.values(texts.claude).filter(one => one.includes(replaces)), replaces).toEqual([])
    }
  })

  it('growth the declaration does not explain still fails, on a row that holds the text and on one that does not', () => {
    for (const name of Object.keys(CEILINGS_BEFORE)) if (!pinned.texts.some(one => texts.claude[name]!.includes(one.text))) expect(repinned(`${texts.claude[name]}x`, texts.claude[name]!.length), name).toBeUndefined()
    for (const { text, replaces } of pinned.texts) {
      const holder = Object.keys(CEILINGS_BEFORE).find(name => texts.claude[name]!.includes(text))!
      const before = texts.claude[holder]!.length - (text.length - replaces.length)
      expect(repinned(texts.claude[holder]!, before)).toBe(texts.claude[holder]!.length)
      expect(repinned(`${texts.claude[holder]}x`, before)).toBeUndefined()
      if (replaces) expect(repinned(`${texts.claude[holder]}${replaces}`, before)).toBeUndefined()
      expect(repinned('x'.repeat(CEILINGS_BEFORE['app-teammate']! + text.length - replaces.length), CEILINGS_BEFORE['app-teammate']!)).toBeUndefined()
      expect(repinned(`${text}${'x'.repeat(CEILINGS_BEFORE['app-teammate']! - replaces.length + 1)}`, CEILINGS_BEFORE['app-teammate']!)).toBeUndefined()
    }
  })
})

describe('G2: no example and no single case in any prompt or runner-menu description', () => {
  it('no quoted Hangul, runner case id or six-syllable run of a case file in any scenario', () => {
    for (const engine of ENGINES) for (const [name, text] of Object.entries(texts[engine])) {
      if (NOT_TEXT.includes(name) || PINNED_EXEMPT.G2.includes(name)) continue
      expect(singleCase(text), `${engine} ${name}`).toBeUndefined()
    }
  })

  it('no description or argument schema on any runner or app menu holds one either', () => {
    for (const { name, description, argsSchema } of everyTool()) if (!PINNED_EXEMPT.G2.includes(`tool:${name}`)) expect(singleCase(`${description}\n${JSON.stringify(argsSchema)}`), name).toBeUndefined()
  })

  it('each pinned G2 exemption still offends, so the list can only shrink', () => {
    const tools = new Map(everyTool().map(one => [`tool:${one.name}`, `${one.description}\n${JSON.stringify(one.argsSchema)}`]))
    for (const name of PINNED_EXEMPT.G2) expect(singleCase(texts.claude[name] ?? tools.get(name) ?? ''), name).toBeDefined()
  })

  it('the check catches one planted line of each kind, and exempts only the owned later-block text; a teammate\'s whole text has no exemption', () => {
    const text = texts.claude['lead-runner']!
    expect(singleCase(`${text}\nSay it like "알겠어요".`)).toBeDefined()
    expect(singleCase(`${text}\nAs in ${caseIds[0]}.`)).toBe(caseIds[0])
    expect(singleCase(`${text}\n${caseRuns[0]}`)).toBe(caseRuns[0])
    expect(caseIds.length).toBeGreaterThan(20)
    expect(quotedHangul('When they name an app (for example, ‘메모 앱으로’), open it.')).toBeDefined()
    for (const name of LIVE) expect(singleCase(`${texts.claude[name]}\nSay it like "알겠어요".`), name).toBeDefined()
    expect(quotedHangul(MEMBER_RULE)).toBeUndefined()
  })
})

describe('G3: each sentence is said once', () => {
  it('no sentence of 25 characters or more appears twice in a scenario', () => {
    for (const engine of ENGINES) for (const [name, text] of Object.entries(texts[engine])) {
      if (NOT_TEXT.includes(name) || PINNED_EXEMPT.G3.includes(name)) continue
      expect(doubled(text), `${engine} ${name}`).toEqual([])
    }
  })

  it('no sentence of 25 characters or more appears twice in the descriptions of one runner or app menu', () => {
    for (const [menu, tools] of Object.entries({ ...runner.menus, ...Object.fromEntries(Object.entries(appMenus).map(([name, one]) => [`app:${name}`, one])) })) {
      if (!PINNED_EXEMPT.G3.includes(`menu:${menu}`)) expect(doubled(tools.map(one => one.description).join('\n')), menu).toEqual([])
    }
  })

  it('each pinned G3 exemption still offends, so the list can only shrink', () => {
    const menus = Object.fromEntries([...Object.entries(appMenus).map(([name, one]) => [`menu:app:${name}`, one]), ...Object.entries(runner.menus).map(([name, one]) => [`menu:${name}`, one])].map(([name, one]) => [name, (one as MenuTool[]).map(tool => tool.description).join('\n')]))
    for (const name of PINNED_EXEMPT.G3) expect(doubled(texts.claude[name] ?? menus[name] ?? ''), name).not.toEqual([])
  })

  it('the check catches a doubled sentence', () => {
    const text = texts.claude['lead-runner']!
    const [first] = sentences(SPEAK_RULE)
    const seen = sentences(`${text}\n${first}`)
    expect(seen.filter((one, at) => seen.indexOf(one) !== at)).toEqual([first])
  })
})

describe('G4: runner-menu descriptions are short capability statements', () => {
  it('the lead, teammate lookup and helper menus are the jobs the real routes hand the engine, by these names in this order', () => {
    expect(Object.fromEntries(Object.entries(runner.menus).map(([menu, tools]) => [menu, tools.map(one => one.name)]))).toEqual(MENUS)
  })

  it('each description is at most 220 characters and each argument description at most 120, with no tool aside, and the lead menu\'s together at most 7,755', () => {
    for (const { name, description, argsSchema } of menuTools()) {
      expect(description.length, name).toBeLessThanOrEqual(220)
      for (const text of argTexts(argsSchema)) expect(text.length, name).toBeLessThanOrEqual(120)
    }
    expect(argTexts({ properties: { q: { type: 'string', description: 'x'.repeat(121) } } })[0]!.length).toBe(121)
    expect(runner.menus['lead']!.reduce((total, { description }) => total + description.length, 0)).toBeLessThanOrEqual(7755)
  })

  it('every tool on every runner and app menu is at its pinned description and argument sizes, at most 220 and 120 apart from today\'s pinned offenders, which can only shrink', () => {
    const measured = Object.fromEntries(everyTool().map(one => [one.name, [one.description.length, ...argTexts(one.argsSchema).map(text => text.length)]]))
    expect(measured).toEqual(descriptions)
    const long = Object.entries(measured).filter(([, [description, ...args]]) => description! > 220 || args.some(one => one > 120)).map(([name]) => name)
    expect(long).toEqual(PINNED_EXEMPT.G4)
  })

  it('no tool text on the three runner menus holds the world\'s folder, and a planted one is caught', () => {
    const holds = (one: MenuTool) => `${one.description}${JSON.stringify(one.argsSchema)}`.includes(runner.dir)
    expect(runner.dir.length).toBeGreaterThan(5)
    expect(Object.values(runner.menus).flat().filter(holds).map(one => one.name)).toEqual([])
    expect(holds({ name: 'planted', description: `Works in ${runner.dir}.`, argsSchema: {} })).toBe(true)
  })

  it('both engine adapters hand the vendor the lead job\'s names and descriptions, with the job\'s argument keys', async () => {
    const job = runner.lead!
    const keys = (schema: object) => Object.keys((schema as { properties?: object }).properties ?? {})
    let served: { name: string; description: string; shape: object }[] = []
    const sdk: SessionSdk = {
      createSdkMcpServer: options => options,
      tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
      query: ({ prompt, options }) => {
        served = (options?.['mcpServers'] as Record<string, { tools: typeof served }>)['engram']!.tools
        async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
          for await (const message of prompt) { void message; yield { type: 'result', subtype: 'success', result: '됐어요.' } }
        }
        return Object.assign(run(), { interrupt: async () => undefined }) as never
      },
    }
    const pool = new SessionPool()
    try { await pool.run({ ...job, signal: undefined, sessionKey: 'budget:adapter' } as ToolSessionJob, { sdk, binary: 'claude', workdir: '/tmp/w', model: 'fixture' }) } finally { pool.closeAll() }
    const server = await startToolServer(job.tools)
    let listed: { name: string; description: string; inputSchema: object }[]
    try {
      listed = (await (await fetch(server.url, { method: 'POST', headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json()).result.tools
    } finally { await server.close() }
    for (const given of [served, listed]) {
      expect(given.map(one => one.name)).toEqual(job.tools.map(one => one.name))
      expect(given.map(one => one.description)).toEqual(job.tools.map(one => one.description))
    }
    job.tools.forEach((one, at) => {
      expect(Object.keys((served[at]!.shape as { shape: object }).shape), one.name).toEqual(keys(one.argsSchema))
      expect(keys(listed[at]!.inputSchema), one.name).toEqual(keys(one.argsSchema))
    })
  })
})

describe('desk and page families, built from their real builders', () => {
  const stub = new Proxy({}, { get: (_t, key) => key === 'then' ? undefined : async () => '' }) as never
  const families = { desk: [...desktopTools(stub), ...quietDesktopTools(stub), ...officeTools(stub)], page: pageTools({}, stub) }
  const FAMILY = { desk: { tools: 24, chars: 3863 }, page: { tools: 11, chars: 2726 } }
  const all = [...families.desk, ...families.page]
  const OTHERS = { list_windows: 108, excel_workbooks: 90, outlook_read: 100, choose: 157, hover: 130, press_key: 133, look: 143 }

  it('each tool left as it is equals its kept text', () => {
    for (const [name, text] of Object.entries(described.kept)) expect(all.find(one => one.name === name)?.description, name).toBe(text)
  })

  it('each changed tool equals its final text, at most 220, with no Hangul, double quotation mark or other tool\'s underscore name', () => {
    const names = all.map(one => one.name).filter(name => name.includes('_'))
    expect(Object.keys(described.final)).toHaveLength(23)
    for (const [name, text] of Object.entries(described.final)) {
      expect(all.find(one => one.name === name)?.description, name).toBe(text)
      expect(text.length, name).toBeLessThanOrEqual(220)
      expect(text, name).not.toMatch(/\p{Script=Hangul}|"/u)
      for (const other of names) if (other !== name) expect(text, `${name}: ${other}`).not.toMatch(new RegExp(`(?<![\\w-])${other}(?![\\w-])`))
    }
  })

  it('every other tool of the four builders stays at its length, at most 220, and no argument text outside the kept tools is over 120', () => {
    for (const one of all.filter(tool => !(tool.name in described.final) && !(tool.name in described.kept))) expect(one.description.length, one.name).toBe(OTHERS[one.name as keyof typeof OTHERS])
    for (const one of all.filter(tool => !(tool.name in described.kept))) {
      expect(one.description.length, one.name).toBeLessThanOrEqual(220)
      for (const text of argTexts(one.argsSchema)) expect(text.length, one.name).toBeLessThanOrEqual(120)
    }
  })

  it('each family sums to its pinned size, which is never raised', () => {
    for (const [family, tools] of Object.entries(families)) {
      expect(tools.length, family).toBe(FAMILY[family as keyof typeof FAMILY].tools)
      expect(tools.reduce((sum, one) => sum + one.description.length, 0), family).toBe(FAMILY[family as keyof typeof FAMILY].chars)
    }
  })
})

describe('G5: the system text is the four parts of the menu it is offered', () => {
  it('on every budget menu and both engines, system is who, can-do, speak and gates, with no later block and no tool name (the identity line\'s own word "team" aside); a teammate or helper is who by its own persona', () => {
    for (const engine of ENGINES) for (const [name, { system, flags, menu, persona: own, self }] of Object.entries(shapes[engine])) {
      const parts = promptParts(flags, own, self)
      expect(Object.keys(parts), `${engine} ${name}`).toEqual(['who', 'canDo', 'speak', 'gates'])
      expect(system, `${engine} ${name}`).toBe([parts.who, parts.canDo, parts.speak, parts.gates].filter(Boolean).join('\n'))
      for (const tool of menu) expect(tool === 'team' ? system.replace(parts.who, '') : system, `${engine} ${name}: ${tool}`).not.toMatch(new RegExp(`(?<![\\w-])${tool}(?![\\w-])`))
      expect(system.split('\n')[0], `${engine} ${name}`).toBe(parts.who)
      expect(parts.speak, `${engine} ${name}`).toBe(own ? own.rule : SPEAK_RULE)
    }
  })

  it('a teammate persona, as built and as the team runner gives it, names no tool', () => {
    const member = (lookup: boolean) => ({ role: 'Haneul', ...(lookup ? { lookup } : {}) }) as TeamMember
    const banned = ['hand_back', 'ask_person', 'assign', 'steer']
    for (const text of [memberPersona(member(true)), memberPersona(member(false))].flatMap(one => [one.who, one.rule])) for (const name of [...banned, ...web.map(one => one.name)]) expect(text).not.toMatch(new RegExp(`(?<![\\w-])${name}(?![\\w-])`))
    for (const engine of ENGINES) for (const name of LIVE) {
      const { menu, persona: given, system } = shapes[engine][name]!, { prompt } = live[engine][name]!
      expect(promptParts(shapes[engine][name]!.flags, given).who, `${engine} ${name}`).toBe(given!.who)
      expect(system.startsWith(given!.who), `${engine} ${name}`).toBe(true)
      expect(prompt, `${engine} ${name}`).not.toContain(given!.who)
      expect(menu, `${engine} ${name}`).toEqual(['search_web', 'open_page', 'read_pages', 'hand_back'])
      for (const tool of [...menu, ...banned]) expect(shapes[engine][name]!.system, `${engine} ${name}: ${tool}`).not.toMatch(new RegExp(`(?<![\\w-])${tool}(?![\\w-])`))
    }
  })

  it('there is no later block: a menu with desktop, team, page and native tools gets the four parts, at most 2,400 characters, byte-identical on both engine ids, and the browser fact on screen is at most 300', async () => {
    const menu = ['search_web', 'open_page', 'read_open_page', 'page_steps', 'page_each', 'press', 'type_text', 'choose', 'press_point', 'app_read', 'app_set', 'open_app', 'desktop_sequence', 'edit_live_document', 'assign', 'collect_results', 'file_read', 'word_write'].map(tool)
    const systems = await Promise.all(ENGINES.map(async engine => (await lead(engine, '메모 앱 열어서 장보기 적어줘', menu, { native })).system))
    const parts = promptParts(flagsOf(menu.map(one => one.name), { native }))
    expect(systems[0]).toBe([parts.who, parts.canDo, parts.speak, parts.gates].join('\n'))
    expect(systems[1]).toBe(systems[0])
    expect(systems[0]!.length).toBeLessThanOrEqual(2400)
    for (const name of menu.map(one => one.name).filter(one => one.includes('_'))) expect(systems[0], name).not.toMatch(new RegExp(`(?<![\\w-])${name}(?![\\w-])`))
    for (const row of ['fill in and press through web pages', 'work in the apps on this computer, in the background while they keep using it', 'edit the document they have open']) expect(parts.canDo.split(row)).toHaveLength(2)
    const open = screenLine({ on: true, url: 'https://museum.example/visit/opening-hours?lang=en' }, undefined)
    const closed = screenLine({ on: false }, 'https://museum.example/visit/opening-hours?lang=en')
    expect(open).toBe('On screen right now: the browser is open at https://museum.example/visit/opening-hours?lang=en, the same window as last turn.')
    expect(closed).toBe('The browser for this conversation has closed; its last address was "https://museum.example/visit/opening-hours?lang=en".')
    for (const line of [open, closed]) expect(line.length).toBeLessThanOrEqual(300)
    expect(screenLine({ on: true, url: 'about:blank' }, 'file:///notes.html')).toBe('')
  })

  it('no prompt code reads an engine id', () => {
    const source = readFileSync(new URL('../../../packages/core/src/prompt.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/engineId/)
    expect(Object.keys(flagsOf([]))).not.toContain('engineId')
  })

})

describe('one identity on every lead path', () => {
  it('the runner and the app lead open with the who sentence holding the bot\'s name, with the role only in a teammate\'s own room, and no turn names the bot a second time', () => {
    const who = { 'app-lead': whoLine({ name: 'Openus' }), 'app-merge': whoLine({ name: 'Openus' }), 'app-mate': whoLine({ name: '보람', role: 'bookkeeping' }), 'app-mate-renamed': whoLine({ name: '한결', role: 'bookkeeping' }) }
    expect(who['app-lead']).toBe('You are Openus, a capable, friendly colleague on this person\'s team, talking with them on a messenger.')
    expect(who['app-mate']).toBe('You are 보람, bookkeeping, a capable, friendly colleague on this person\'s team, talking with them on a messenger.')
    expect(whoLine()).toBe('You are a capable, friendly colleague on this person\'s team, talking with them on a messenger.')
    for (const engine of ENGINES) expect(shapes[engine]['lead-runner']!.system.split('\n')[0], engine).toBe(who['app-lead'])
    for (const [name, line] of Object.entries(who)) {
      const { system, prompt } = identity[name]!
      expect(system.split('\n')[0], name).toBe(line)
      expect(system.split('You are ').length, name).toBe(2)
      expect(prompt, name).not.toMatch(/You are /)
      expect(prompt, name).not.toMatch(PRODUCT_NAMES)
    }
    expect(identity['app-mate-renamed']!.system).not.toContain('보람')
  })

  it('the bot\'s standing brief is one data line of its own room\'s turn, never in the system', () => {
    expect(identity['app-mate']!.prompt.split('\n')).toContain('Their standing brief for you: keeps receipts and monthly spending in order')
    expect(identity['app-mate']!.system).not.toContain('keeps receipts')
    for (const name of ['app-lead', 'app-merge', 'app-mate-renamed']) expect(identity[name]!.prompt, name).not.toContain('Their standing brief')
  })

  it('no assembled system holds the charter or an internal word', () => {
    const systems = [...ENGINES.flatMap(engine => Object.values(shapes[engine]).map(one => one.system)), ...Object.values(identity).map(one => one.system)]
    expect(systems.length).toBeGreaterThan(10)
    for (const system of systems) expect(system).not.toMatch(/\b(?:charter|persona)\b/i)
    for (const system of systems) expect(system).not.toMatch(PRODUCT_NAMES)
  })
})

describe('the speak block', () => {
  const LEADS = ['lead-bare', 'lead-lookup', 'lead-runner', 'lead-full'] as const
  const USE_RULE = 'A fact you remember or that was said earlier goes into an answer only when'
  it('is one text at its pinned size, said once in every lead system on the runner and the app, on both engines', () => {
    expect(SPEAK_RULE.length).toBe(1014)
    const systems = [...ENGINES.flatMap(engine => LEADS.map(name => shapes[engine][name]!.system)), ...Object.values(identity).map(one => one.system)]
    expect(systems).toHaveLength(LEADS.length * ENGINES.length + Object.keys(identity).length)
    for (const system of systems) expect(system.split(SPEAK_RULE)).toHaveLength(2)
  })

  it('the turn carries what they told and the earlier conversation as data, and adds no rule about using them: that is the speak block\'s', () => {
    const history = [{ role: 'user' as const, text: '우리 집 강아지 이름은 콩이야', at: '2026-12-01T09:00:00.000Z' }, { role: 'assistant' as const, text: '콩이, 귀여운 이름이에요.', at: '2026-12-01T09:00:02.000Z' }]
    const job = promptFor('work', { task: '콩이 산책 시간 정해줘', flags: flagsOf(['search_web']), memory: '- 아침 7시에 출근해요', history })
    const turn = `${job.prompt}\n${job.opening ?? ''}`
    expect(turn).toContain('- 아침 7시에 출근해요')
    expect(turn).toContain('우리 집 강아지 이름은 콩이야')
    expect(turn.split(USE_RULE).length - 1).toBe(0)
    expect(SPEAK_RULE).toContain('use what you remember without saying so')
    expect(job.system).not.toContain(USE_RULE)
  })
})

describe('the gate sentences and turn notes survive word for word', () => {
  const count = (text: string, sentence: string) => text.split(sentence).length - 1
  it.each(Object.keys(keep))('each sentence held for %s appears as often as the keep list says', name => {
    for (const [sentence, times] of Object.entries(keep[name]!)) expect(count({ ...texts.claude, ...held }[name]!, sentence), sentence.slice(0, 80)).toBe(times)
  })

  it('a sentence that is missing or doubled is caught', () => {
    const [sentence] = Object.keys(keep['lead-runner']!)
    const text = texts.claude['lead-runner']!
    expect(count(text, sentence!)).toBe(1)
    expect(count(text.replace(sentence!, ''), sentence!)).not.toBe(1)
    expect(count(`${text}${sentence}`, sentence!)).not.toBe(1)
  })
})

describe('G6: language is said once, in the speak block', () => {
  const said = (text: string) => text.split(/\blanguage\b|\bin Korean,/).length - 1
  it('each lead and quick scenario says language once; a teammate and a helper, who never write to the person, say it nowhere', () => {
    for (const engine of ENGINES) for (const [name, text] of Object.entries(texts[engine])) {
      if (NOT_TEXT.includes(name) || (APP as readonly string[]).includes(name) || (ONE_SHOT as readonly string[]).includes(name)) continue
      expect(said(text), `${engine} ${name}`).toBe(/^(lead|quick)-/.test(name) ? 1 : 0)
    }
  })

  it('the fallback, session and proposal code carry no language rule of their own and no copy of the speak block', () => {
    const core = (file: string) => readFileSync(new URL(`../../../packages/core/src/${file}`, import.meta.url), 'utf8')
    for (const file of ['agent-prompt.ts', 'agent-session.ts', 'task-proposal.ts']) {
      for (const phrase of ['their language', 'person\'s language', 'SAME LANGUAGE', 'language they wrote']) expect(core(file), `${file}: ${phrase}`).not.toContain(phrase)
      expect(core(file), file).not.toContain(SPEAK_RULE.slice(0, 60))
    }
    expect(core('prompt.ts').split(SPEAK_RULE.slice(0, 60)).length - 1).toBe(1)
  })
})
