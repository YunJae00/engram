import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentTool } from '../../../packages/core/src/agent-loop.js'
import { RELEVANCE_RULE } from '../../../packages/core/src/agent-history.js'
import { stepPrompt, wrapUpPrompt } from '../../../packages/core/src/agent-prompt.js'
import { screenPrompt } from '../../../packages/core/src/agent-screen.js'
import { ANSWER_NOW, withSteer } from '../../../packages/core/src/agent-session.js'
import { AGENTS_MD_V1 } from '../../../packages/core/src/agents-template.js'
import { rememberPrompt } from '../../../packages/core/src/bot-memory.js'
import { handoffBrief, WRITER_RULE } from '../../../packages/core/src/company-tools.js'
import { resolveConflicts } from '../../../packages/core/src/conflict.js'
import { continuationPrompt, SOURCE_TITLES_RULE, type DelegatedTask, type TeamMember } from '../../../packages/core/src/delegated-tasks.js'
import { engineCwd, type Engine, type EngineJobInput, type ToolSessionJob } from '../../../packages/core/src/engine/types.js'
import { runErrand } from '../../../packages/core/src/errand.js'
import { habitPrompt, habitRevisePrompt } from '../../../packages/core/src/habit-chains.js'
import { visionExtractor } from '../../../packages/core/src/ingest.js'
import { buildJ1, buildJ2, buildJ3, buildJ4, buildJ5, buildJ6, buildJ7, buildJ8 } from '../../../packages/core/src/jobs/librarian.js'
import { buildJ9 } from '../../../packages/core/src/jobs/hub.js'
import { buildJ10, digestInput } from '../../../packages/core/src/jobs/digest.js'
import { buildJ11 } from '../../../packages/core/src/jobs/session-harvest.js'
import { buildJ12 } from '../../../packages/core/src/jobs/resolve.js'
import { buildJ13 } from '../../../packages/core/src/jobs/closure.js'
import { MEMORY_MCP_TOOLS } from '../../../packages/core/src/mcp.js'
import { ESCALATE_TOOL, HAND_OFF_TOOL, HELPER_PERSONA, promptFor, promptParts, QUICK_BASE, sessionFlags, SPEAK_RULE, WHO } from '../../../packages/core/src/prompt.js'
import { expandQueries } from '../../../packages/core/src/retrieval.js'
import type { Note } from '../../../packages/core/src/schema.js'
import { distillPrompt, turnSkillPrompt } from '../../../packages/core/src/skills.js'
import { playbookContext } from '../../../packages/core/src/task-playbooks.js'
import { proposalPrompt } from '../../../packages/core/src/task-proposal.js'
import { ANSWER_FROM_THIS, LOOKUP_RULE, memberPersona, PRIOR_PRICE_NOTE, TAKEN_OFF } from '../../../packages/core/src/team-hire-tools.js'
import { checkedSearch } from '../../../packages/core/src/teammate-search.js'
import { guidePrompt } from '../../../packages/core/src/work-guide.js'
import { labelPrompt } from '../../../packages/core/src/work-map.js'
import { WORK_METHOD_RULE } from '../../../packages/core/src/work-capabilities.js'
import { taskPlan } from '../../../packages/core/src/agent-plan.js'
import { collectionProgress } from '../../../packages/core/src/collection-progress.js'
import { browserReadBatch } from '../../../packages/core/src/browser-read-batch.js'
import { navigationTools } from '../../../packages/core/src/comet-navigation-tools.js'
import { pageTools } from '../../../packages/core/src/comet-page-tools.js'
import { cometTools } from '../../../packages/core/src/comet-tools.js'
import { assignTool, steerTool, stopTool } from '../../../packages/core/src/company-tools.js'
import { quietDesktopTools } from '../../../packages/core/src/desktop-quiet-tools.js'
import { desktopTools } from '../../../packages/core/src/desktop-tools.js'
import { documentTools } from '../../../packages/core/src/document-tools.js'
import { fileWorkTools } from '../../../packages/core/src/file-work.js'
import { workbookTool } from '../../../packages/core/src/file-workbook.js'
import { keepHowToTool, keepInMindTool, searchChatsTool } from '../../../packages/core/src/learning-tools.js'
import { liveDocumentCompose } from '../../../packages/core/src/live-document-compose.js'
import { liveDocumentTools } from '../../../packages/core/src/live-document-tools.js'
import { officeEditTools } from '../../../packages/core/src/office-edit-tools.js'
import { officeTools } from '../../../packages/core/src/office-tools.js'
import { pageDoTool } from '../../../packages/core/src/page-do.js'
import { pageEachTool } from '../../../packages/core/src/page-each.js'
import { preferences } from '../../../packages/core/src/preferences-tools.js'
import { offerStudyTool, studyFindingsTool } from '../../../packages/core/src/study.js'
import { routineDraftTool } from '../../../packages/core/src/task-proposal.js'
import { handBackTool } from '../../../packages/core/src/team-hire-tools.js'
import { teamTool } from '../../../packages/core/src/team-tools.js'
import { calculationTool } from '../../../packages/core/src/work-calculation.js'
import { evidenceTools } from '../../../packages/core/src/work-evidence.js'
import { standingApprovalsTool } from '../src/main/approval-tools.js'
import { permissionStateTool } from '../src/main/desktop-permission-state.js'
import { systemVolumeTool } from '../src/main/desktop-volume.js'
import { fileMoveTool } from '../src/main/file-move.js'
import { notificationsTool } from '../src/main/notification-watch.js'
import { officeBuildTools } from '../src/main/office-agent.js'
import { renderTool } from '../src/main/render-file.js'
import { resultCheckTool } from '../src/main/result-check.js'
import { teammateSettingsTool } from '../src/main/teammate-tools.js'
import { openWorld, worldTools } from '../src/main/answer.js'
import { taskRecall } from '../src/main/comet-memory.js'
import { titleFor } from '../src/main/comet-title.js'
import { devClaudeInstructions } from '../src/main/dev-instructions.js'
import { DESKTOP_CONSENT_CONTEXT, PERMISSION_STATE_DESCRIPTION } from '../src/main/desktop-opt-in.js'
import { leadJobOptions } from '../src/main/ipc.js'
import { verifySetupConnection } from '../src/main/setup-connection.js'
import { emptyRetryNote } from '../src/main/team-runner.js'

type Entry = string | { unreachable: string } | { length: number; sha256: string }
const FIXTURE = new URL('fixtures/prompt-inventory.json', import.meta.url)
const ROOT = new URL('../../../', import.meta.url).pathname

const UNREACHABLE: Record<string, string> = {
  'chat.no-bot.rules': 'apps/desktop/src/main/ipc.ts:rules',
  'chat.no-bot.clock': 'apps/desktop/src/main/ipc.ts:clock',
  'chat.no-bot.empty-vault': 'apps/desktop/src/main/ipc.ts:background',
  'team.brief': 'apps/desktop/src/main/team.ts:sync:brief',
  'habit.bot-charter': 'apps/desktop/src/main/habits-ipc.ts:purpose',
  'work-guide.retry': 'apps/desktop/src/main/work-guide-learn.ts:ask',
  'session.unsaid': 'packages/core/src/agent-session.ts:UNSAID_NOTE',
  'session.still-running': 'packages/core/src/agent-session.ts:STILL_RUNNING',
  'session.landed': 'packages/core/src/agent-session.ts:landedResult',
  'session.late-steer': 'packages/core/src/agent-session.ts:lateSteer',
  'session.out-of-calls': 'packages/core/src/agent-session.ts:runToolSession',
  'session.not-run': 'packages/core/src/agent-session.ts:runToolSession',
  'session.retry-step': 'apps/desktop/src/main/engine-claude-session.ts:RETRY_STEP',
  'task.readback': 'apps/desktop/src/main/task-runner.ts:readbackPrompt',
  'task.context.answer': 'apps/desktop/src/main/task-runner.ts:extra',
  'task.context.resumed': 'apps/desktop/src/main/task-runner.ts:extra',
  'task.context.scheduled': 'apps/desktop/src/main/task-runner.ts:extra',
  'team.assign-note': 'packages/core/src/company-tools.ts:ASSIGN_NOTE',
  'team.maker-note': 'packages/core/src/company-tools.ts:MAKER_NOTE',
  'attachments.header': 'apps/desktop/src/main/chat-attachments.ts:readChatAttachments',
  'codex.tool-reach': 'apps/desktop/src/main/engine-codex.ts:TOOL_REACH',
  'codex.native-reach': 'apps/desktop/src/main/engine-codex.ts:NATIVE_REACH',
  'connection.key-probe': 'apps/desktop/src/main/brain-connections.ts:checkConnection',
  'decision.quiet-do.rules': 'apps/desktop/src/main/desktop-quiet-do.ts:RULES',
  'decision.quiet-do.ready': 'apps/desktop/src/main/desktop-quiet-do.ts:READY_INSTRUCTIONS',
  'decision.page-do': 'packages/core/src/page-do.ts:INSTRUCTIONS',
  'dev.claude.plan': 'apps/desktop/src/main/dev-claude.ts:DevClaude',
  'dev.codex.plan': 'apps/desktop/src/main/dev-codex.ts:DevCodex',
  'mcp.instructions': 'packages/core/src/mcp.ts:startMcpServer',
  'tool.external': 'apps/desktop/src/main/external-connection.ts:BEGIN,FINISH,ROUTINE,KEEP',
  'tool.desk_activity': 'apps/desktop/src/main/ipc.ts:registerIpc',
  'tool.read_attachment': 'apps/desktop/src/main/chat-attachments.ts:readChatAttachments',
}

const NOW = new Date('2026-11-26T00:00:00.000Z')
const PATHS = { root: '/v', workspace: '/v/workspace', privateDir: '/v/.engram/private', cache: '/v/.engram', inbox: '/v/inbox', views: '/v/_views' } as never
const WORKDIR = engineCwd(PATHS)

function note(id: string): Note {
  return { front: { id, type: 'decision', status: 'current', created: '2026-11-01T00:00:00.000Z', updated: '2026-11-02T00:00:00.000Z', derived_from: [], tags: [], aliases: [] }, body: `# {title ${id}}\n{body ${id}}` } as unknown as Note
}

function scripted(reply: (prompt: string) => string = () => 'OK'): { engine: Engine; prompts: string[]; jobs: ToolSessionJob[] } {
  const prompts: string[] = [], jobs: ToolSessionJob[] = []
  const engine = {
    id: 'mock', vision: true,
    detect: async () => ({ installed: true, loggedIn: true }),
    run: async function* (job: EngineJobInput) { prompts.push(job.prompt); yield { type: 'result', text: reply(job.prompt) } },
    quick: async (prompt: string) => { prompts.push(prompt); return reply(prompt) },
    runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: '' } },
  } as unknown as Engine
  return { engine, prompts, jobs }
}

const stub: unknown = new Proxy(function () {}, { get: (_target, key) => key === 'then' ? undefined : stub, apply: () => stub })
const toolText = (tool: { description: string; argsSchema?: object; inputSchema?: object }) => `${tool.description}\n${JSON.stringify(tool.argsSchema ?? tool.inputSchema)}`

async function librarian(add: (key: string, text: string) => void): Promise<void> {
  const one = note('n-1'), two = note('n-2')
  const specs = {
    J1: buildJ1(PATHS, '', '{file}', '{content}', NOW),
    J2: await buildJ2(PATHS, '', one, [two], NOW),
    J3: buildJ3(PATHS, '', [one], [two], NOW),
    J4: buildJ4(PATHS, '', [one], [two], NOW),
    J5: buildJ5(PATHS, '', [one], NOW),
    J6: buildJ6(PATHS, '', [one], NOW),
    J7: buildJ7(PATHS, '', [[one, two]], NOW),
    J8: buildJ8(PATHS, '', { loops: [], upcoming: [], cards: [] }, NOW),
    J9: buildJ9(PATHS, '', [one, two], null, NOW, '{subject}'),
    J10: buildJ10(PATHS, '', digestInput([one], NOW), NOW),
    J11: buildJ11(PATHS, '', '{project}', [], ['{kept title}']),
    J12: buildJ12(PATHS, '', { card: { id: 'c-1', cardType: 'conflict', targets: ['n-1', 'n-2'], rationale: '{rationale}', proposed: '' } as never, notes: [one, two] } as never, NOW),
    J13: buildJ13(PATHS, '', { loops: [one], conclusions: [two] }, NOW),
  }
  for (const [kind, spec] of Object.entries(specs)) add(`librarian.${kind}`, spec.prompt)
  add('librarian.agents-md', AGENTS_MD_V1)
}

async function inventory(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const add = (key: string, text: string) => {
    if (typeof text !== 'string' || (key in out && out[key] !== text)) throw new Error(`no single text for ${key}`)
    out[key] = text
  }
  const flags = (names: string[], options: Parameters<typeof sessionFlags>[1] = {}) => sessionFlags(names.map(name => ({ name })), options)
  const native = (commands: 'sandboxed' | 'sandboxed-ask' | 'open', mode: 'once' | 'each' | 'auto') => ({ cwd: '{cwd}', workspace: '{workspace}', readRoots: [], commands, mode, decide: async () => ({ behavior: 'allow' as const }) })

  add('lead.who', WHO)
  add('lead.speak', SPEAK_RULE)
  add('lead.can-do.all', promptParts({ desktop: false, workflow: false, browser: false, planned: false, pageSteps: false }).canDo)
  for (const commands of ['sandboxed', 'sandboxed-ask', 'open'] as const)
    for (const mode of ['once', 'each', 'auto'] as const) add(`lead.can-do.native.${commands}.${mode}`, promptParts(flags([], { native: native(commands, mode) })).canDo)
  add('lead.can-do.native.lookup', promptParts(flags([], { native: native('open', 'once'), lookup: true })).canDo)
  add('lead.gates.bare', promptParts(flags([])).gates)
  add('lead.gates.work', promptParts(flags(['open_page'], { native: native('open', 'once') })).gates)
  add('lead.gates.lookup-desktop', promptParts(flags(['open_app'], { lookup: true })).gates)
  add('lead.later.work', promptParts({ ...flags(['open_app', 'open_page', 'page_do', 'page_steps']), browser: true, planned: true, workflow: false }).later.join('\n'))
  add('lead.work-method', WORK_METHOD_RULE)
  add('lead.turn.full', promptFor('work', {
    task: '{task}', flags: flags(['open_app']), persona: '{persona}', memory: '{memory}', onScreen: '{on screen}', resume: '{resume}',
    skills: [{ name: '{skill}', description: '{skill description}' }],
    history: [{ role: 'user', text: '{earlier ask}' }, { role: 'assistant', text: '{earlier answer}' }],
    context: { roster: '{roster}', handedBack: '{handed back}', attachments: '{attachments}', recovery: '{recovery}', turn: '{turn}', team: '{team}', outputs: '{outputs}', plan: true, calendar: '{calendar}', firstLine: { shown: '{first line}' }, escalated: { why: '{why}', heard: ['{heard}'] } },
  }).prompt)
  add('lead.turn.opening', promptFor('work', { task: '', flags: flags([]), history: [{ role: 'user', text: '{earlier ask}' }, { role: 'assistant', text: '{earlier answer}' }] }).opening!)
  add('lead.turn.bare', promptFor('work', { task: '{task}', flags: flags([]), context: { firstLine: { pending: true }, escalated: { why: '{why}', heard: [] } } }).prompt)
  add('lead.relevance', RELEVANCE_RULE)
  add('lead.app-persona', leadJobOptions({ engineId: 'claude', tools: [], imagePaths: [], context: () => ({}), skills: async () => [], report: false, guided: false, bot: { id: 'b-1', name: '{name}', purpose: '{charter}' } } as never).persona!)
  add('lead.app-persona.unnamed', leadJobOptions({ engineId: 'claude', tools: [], imagePaths: [], context: () => ({}), skills: async () => [], report: false, guided: false, bot: { id: 'b-1' } } as never).persona!)
  add('lead.steer', withSteer('{text}', ['{said}']))
  add('lead.desktop-consent', DESKTOP_CONSENT_CONTEXT)

  add('quick.base', QUICK_BASE)
  add('quick', promptFor('quick', { message: '{message}', said: ['{said 1}', '{said 2}'] }))
  add('quick.bare', promptFor('quick', { message: '{message}' }))

  const member = { id: 'm1', parentId: null, depth: 1, role: '{role}', brief: '{brief}', state: 'working', sessionKey: 'k', hiredAt: NOW.toISOString() } as TeamMember
  add('teammate.persona', memberPersona(member))
  add('teammate.persona.lookup', memberPersona({ ...member, lookup: true }))
  add('teammate.lookup-rule', LOOKUP_RULE)
  add('teammate.answer-from-this', ANSWER_FROM_THIS)
  add('teammate.prior-price', PRIOR_PRICE_NOTE)
  add('teammate.taken-off', TAKEN_OFF)
  add('teammate.empty-retry', emptyRetryNote(['{said}'], ['{other}']))
  add('teammate.answer-now', ANSWER_NOW)
  add('helper.persona', HELPER_PERSONA)
  add('writer.rule', WRITER_RULE)
  add('writer.handoff-brief', handoffBrief('{brief}', '{from}', '{result}', '{job}'))
  add('team.source-titles', SOURCE_TITLES_RULE)
  const task = { id: 't-1', goal: '{goal}', result: '{result}', state: 'running' } as unknown as DelegatedTask
  for (const reason of ['limit', 'restart', 'answer', 'approved', 'verify', 'report'] as const) add(`task.continuation.${reason}`, continuationPrompt(task, reason, '{detail}'))
  add('task.playbook', playbookContext({ goal: '{goal}', urls: ['{url}'], method: ['{step}'], at: NOW.toISOString() }))

  const judge = scripted()
  const search = checkedSearch({ name: 'search_web', description: '', argsSchema: {}, run: async () => 'results for "{query}"\n- {title} — https://a.example/1' } as AgentTool, { ask: () => '{ask} top 3', write: judge.engine.quick as never, due: () => Date.now() + 60_000 })
  await search.run({ query: '{query}' }, {} as never)
  add('teammate.search-judge', judge.prompts[0]!)

  const title = scripted()
  await titleFor(title.engine, WORKDIR, '{message}', '{answer}')
  add('title', title.prompts[0]!)
  add('memory.remember', rememberPrompt({ user: '{user}', answer: '{answer}', previous: '{previous}', places: ['{place}'] }, ['{known}']))
  add('memory.task-recall', taskRecall({ search: () => [{ id: 'n-1' }], get: () => note('n-1') } as never, '{task}'))
  add('skill.from-notes', distillPrompt({ slug: '{slug}', folder: '{folder}', notes: [note('n-1')] }))
  add('skill.from-turn', turnSkillPrompt('{goal}', ['{step}'], [{ name: '{script}', text: '{script text}' }]))
  add('habit.draft', habitPrompt({ key: '{key}', steps: [{ app: '{app}', label: '{label}', titles: ['{title}'] }], times: [NOW.toISOString()] } as never, '{language}'))
  add('habit.revise', habitRevisePrompt({ title: '{title}', description: '{description}', body: '{body}' }, ['{answer}']))
  add('work-map.labels', labelPrompt({ builtAt: NOW.toISOString(), windowDays: 30, places: [{ host: '{host}', bookmarks: ['{bookmark}'], pages: [{ title: '{page}' }] }] } as never))
  add('work-guide', guidePrompt([{ question: '{question}', answer: '{answer}' }], '{current}'))
  add('routine.proposal', proposalPrompt({ user: '{user}', answer: '{answer}', steps: ['{step}'], history: [{ role: 'user', text: '{earlier}' }] }))

  const expand = scripted()
  await expandQueries(expand.engine, WORKDIR, '{question}')
  add('retrieval.expansion', expand.prompts[0]!)

  const merge = scripted()
  const stage: Record<string, string> = { ':1:a.md': '{base}', ':2:a.md': '{mine}', ':3:a.md': '{theirs}' }
  await resolveConflicts({ paths: PATHS, raw: () => ({ raw: async (args: string[]) => { if (args[0] === 'show') return stage[args[1]!]; throw new Error('stop') }, add: async () => undefined }) } as never, ['a.md'], merge.engine).catch(() => undefined)
  add('sync.merge', merge.prompts[0]!)

  const errand = scripted(prompt => prompt.startsWith('JOB: ERRAND-PLAN') ? JSON.stringify({ queries: ['{q1}', '{q2}'], start_urls: ['https://a.example/'], note_title: '{note title}' })
    : prompt.startsWith('JOB: ERRAND-DISTILL') ? JSON.stringify({ points: [{ text: '{point}', source_ids: ['n-1', 'https://a.example/'] }] }) : '{composed}'.repeat(10))
  await runErrand(PATHS, { engine: errand.engine, workdir: WORKDIR, retrieve: async () => [{ id: 'n-1', title: '{note}', body: '{note body}', created: NOW.toISOString() }], courier: { fetchPage: async (url: string) => ({ url, title: '{page}', text: '{page text}'.repeat(40) }) } }, '{goal}')
  for (const [at, key] of ['errand.plan', 'errand.distill', 'errand.web-distill', 'errand.compose'].entries()) add(key, errand.prompts[at]!)

  const check = scripted()
  await verifySetupConnection(check.engine, WORKDIR).catch(() => undefined)
  add('connection.engine-check', check.prompts[0]!)
  const vision = scripted()
  await visionExtractor(PATHS, [vision.engine])!('{path}')
  add('ingest.vision', vision.prompts[0]!)

  let worldMenu: AgentTool[] = []
  const dir = await mkdtemp(join(tmpdir(), 'prompt-inventory-'))
  try {
    await writeFile(join(dir, 'CLAUDE.md'), '{file text}')
    add('dev.claude.project-instructions', await devClaudeInstructions(dir))
    worldMenu = worldTools(await openWorld(dir, scripted().engine), '{message}')
  } finally { await rm(dir, { recursive: true, force: true }) }

  const step = [{ tool: 'search_web', args: { query: '{query}' }, observation: '{observation}' }]
  const guidedTools = [{ name: 'search_web', description: '{description}', argsSchema: {}, run: async () => '' }] as AgentTool[]
  add('guided.step', stepPrompt('{task}', guidedTools, step as never))
  add('guided.answer', wrapUpPrompt('{task}', guidedTools, step as never))
  add('guided.screen', screenPrompt('{prompt}', '{on screen}', [{ name: 'open_app', description: '', argsSchema: {}, run: async () => '' }] as AgentTool[], '{attachments}'))

  const member1 = { id: 'm1', parentId: null, depth: 1, role: '{role}', brief: '{brief}', state: 'working', sessionKey: 'k', hiredAt: NOW.toISOString() } as TeamMember
  const menus: Record<string, AgentTool[]> = {
    world: worldMenu,
    comet: cometTools(stub as never), navigation: navigationTools(stub as never), page: pageTools(stub as never, stub as never),
    desktop: desktopTools(stub as never), quiet: quietDesktopTools(stub as never), office: officeTools(stub as never), officeEdit: officeEditTools(stub as never),
    document: documentTools(stub as never, stub as never, stub as never), liveDocument: [...liveDocumentTools(stub as never), liveDocumentCompose(stub as never)],
    fileWork: [...fileWorkTools({ directory: '/w', approveRead: async () => false }), workbookTool('/w')], evidence: evidenceTools(stub as never),
    learning: [keepInMindTool(stub as never), keepHowToTool(stub as never), searchChatsTool(stub as never), offerStudyTool(stub as never), studyFindingsTool(stub as never), routineDraftTool(() => undefined)],
    team: [teamTool(PATHS, () => undefined), assignTool(PATHS, stub as never, () => undefined), steerTool(PATHS, stub as never, () => undefined), stopTool(async () => []), handBackTool(member1, () => 1, () => undefined)],
    work: [calculationTool(), taskPlan([]).tool, collectionProgress([]).tool, browserReadBatch(stub as never), preferences(stub as never).tool(), pageDoTool(stub as never, stub as never)!, pageEachTool(stub as never)! as AgentTool],
    app: [systemVolumeTool(), permissionStateTool(() => stub as never), teammateSettingsTool(PATHS, 'b-1', () => undefined), renderTool(stub as never), resultCheckTool(), fileMoveTool(PATHS, () => undefined), notificationsTool(stub as never), standingApprovalsTool(stub as never), ...officeBuildTools(undefined, '', () => undefined)],
  }
  for (const [label, menu] of Object.entries(menus))
    for (const tool of menu) add(`tool.${tool.name}` in out && out[`tool.${tool.name}`] !== toolText(tool) ? `tool.${label}.${tool.name}` : `tool.${tool.name}`, toolText(tool))
  for (const tool of [HAND_OFF_TOOL, ESCALATE_TOOL]) add(`tool.${tool.name}`, toolText(tool))
  for (const tool of MEMORY_MCP_TOOLS) add(`tool.mcp.${tool.name}`, toolText(tool))
  add('tool.permission_state.description', PERMISSION_STATE_DESCRIPTION)
  await librarian(add)
  return out
}

const fixture = (): Record<string, Entry> => JSON.parse(readFileSync(FIXTURE, 'utf8'))
const productNames = (() => { const list = JSON.parse(readFileSync(new URL('../../../scripts/product-names.json', import.meta.url), 'utf8')) as { hard: string[]; pinned: Record<string, unknown> }; return [...list.hard, ...Object.keys(list.pinned)] })()
const pinned = (text: string): Entry => productNames.some(name => text.toLowerCase().includes(name)) ? { length: text.length, sha256: createHash('sha256').update(text).digest('hex') } : text

describe('every model text is in the inventory', () => {
  it('builds each reachable text from the product code at the pinned bytes', async () => {
    const built: Record<string, Entry> = { ...Object.fromEntries(Object.entries(await inventory()).map(([key, text]) => [key, pinned(text)])), ...Object.fromEntries(Object.entries(UNREACHABLE).map(([key, where]) => [key, { unreachable: where }])) }
    const sorted = Object.fromEntries(Object.keys(built).sort().map(key => [key, built[key]!]))
    if (process.env['UPDATE_INVENTORY']) writeFileSync(FIXTURE, `${JSON.stringify(sorted, null, 2)}\n`)
    expect(sorted).toEqual(fixture())
  })

  it('pins the known-unreachable texts exactly', () => {
    const marked = Object.entries(fixture()).filter(([, entry]) => typeof entry !== 'string' && 'unreachable' in entry).map(([key]) => key).sort()
    expect(marked).toEqual(Object.keys(UNREACHABLE).sort())
  })
})

const SWEEP = /engine\.run\(|collectResult\(|\.quick\(|runTools\.call\(|sdk\.query\(|thread\/start|turn\/start/

const CALL_SITES: Record<string, string[]> = {
  'apps/desktop/src/main/ai-selection.ts': [],
  'apps/desktop/src/main/comet-memory.ts': ['memory.remember'],
  'apps/desktop/src/main/comet-title.ts': ['title'],
  'apps/desktop/src/main/codex-native.ts': ['codex.tool-reach', 'codex.native-reach'],
  'apps/desktop/src/main/dev-claude.ts': ['dev.claude.plan', 'dev.claude.project-instructions'],
  'apps/desktop/src/main/dev-codex.ts': ['dev.codex.plan'],
  'apps/desktop/src/main/engine-claude-session.ts': ['session.retry-step'],
  'apps/desktop/src/main/engine-claude-voice.ts': ['quick.base', 'tool.hand_off'],
  'apps/desktop/src/main/engine-claude.ts': [],
  'apps/desktop/src/main/engine-codex-voice.ts': ['quick.base', 'tool.hand_off'],
  'apps/desktop/src/main/first-line.ts': ['quick'],
  'apps/desktop/src/main/habit-drafts.ts': ['habit.draft', 'habit.revise'],
  'apps/desktop/src/main/ipc.ts': ['skill.from-turn', 'chat.no-bot.rules', 'chat.no-bot.clock', 'chat.no-bot.empty-vault'],
  'apps/desktop/src/main/keeper.ts': ['skill.from-notes'],
  'apps/desktop/src/main/setup-connection.ts': ['connection.engine-check'],
  'apps/desktop/src/main/team.ts': ['team.brief'],
  'apps/desktop/src/main/work-guide-learn.ts': ['work-guide', 'work-guide.retry'],
  'apps/desktop/src/main/work-map-job.ts': ['work-map.labels'],
  'packages/core/src/agent-loop.ts': ['guided.step', 'guided.answer', 'guided.screen'],
  'packages/core/src/agent-session.ts': ['lead.turn.full', 'session.unsaid', 'session.late-steer', 'session.landed', 'session.still-running', 'session.out-of-calls', 'session.not-run', 'lead.steer'],
  'packages/core/src/conflict.ts': ['sync.merge'],
  'packages/core/src/engine/types.ts': [],
  'packages/core/src/errand.ts': ['errand.plan', 'errand.distill', 'errand.web-distill', 'errand.compose'],
  'packages/core/src/ingest.ts': ['ingest.vision'],
  'packages/core/src/jobs/runner.ts': ['librarian.J1', 'librarian.J2', 'librarian.J3', 'librarian.J4', 'librarian.J5', 'librarian.J6', 'librarian.J7', 'librarian.J8', 'librarian.J9', 'librarian.J10', 'librarian.J11', 'librarian.J12', 'librarian.J13', 'librarian.agents-md'],
  'packages/core/src/retrieval.ts': ['retrieval.expansion'],
}
const PASS_THROUGH = ['apps/desktop/src/main/ai-selection.ts', 'apps/desktop/src/main/engine-claude.ts', 'packages/core/src/engine/types.ts']

function sources(): [string, string][] {
  return ['apps/desktop/src', 'packages/core/src'].flatMap(dir => (readdirSync(join(ROOT, dir), { recursive: true }) as string[])
    .filter(file => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map(file => join(ROOT, dir, file))
    .map(path => [relative(ROOT, path), readFileSync(path, 'utf8')] as [string, string]))
}

const callSiteFiles = (files: [string, string][]): string[] => files.filter(([, text]) => SWEEP.test(text)).map(([path]) => path).sort()
const strays = (files: [string, string][]): string[] => callSiteFiles(files).filter(path => !(path in CALL_SITES))

describe('no model call outside the closed list of call-site files', () => {
  it('finds a model call site only in the pinned files, each mapped to inventory keys', () => {
    const found = callSiteFiles(sources())
    expect(found).toEqual(Object.keys(CALL_SITES).sort())
    const keys = fixture()
    for (const [file, mapped] of Object.entries(CALL_SITES)) {
      expect(mapped.length > 0 || PASS_THROUGH.includes(file), file).toBe(true)
      for (const key of mapped) expect(keys[key], `${file} -> ${key}`).toBeDefined()
    }
  })

  it('fails on a call site planted in any other file', () => {
    expect(strays([['apps/desktop/src/main/new-feature.ts', 'const said = await collectResult(engine, { prompt })'], ['apps/desktop/src/main/comet-title.ts', 'engine.run({ prompt })']])).toEqual(['apps/desktop/src/main/new-feature.ts'])
    expect(strays(sources())).toEqual([])
  })
})

describe('a text that holds a listed product name is pinned by length and hash, so the fixture adds no hit to the name scan', () => {
  it('pins such a text by its bytes without holding them, and any other text as it is', () => {
    const text = `Notes from the ${productNames.at(-1)!.toUpperCase()} archive`
    expect(pinned(text)).toEqual({ length: text.length, sha256: createHash('sha256').update(text).digest('hex') })
    expect(pinned('Notes from the archive')).toBe('Notes from the archive')
    expect(JSON.stringify(fixture()).toLowerCase()).not.toMatch(new RegExp(productNames.join('|')))
  })
})
