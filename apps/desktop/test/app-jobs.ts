import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { AgentTool, DelegatedTask, Engine, ToolSessionJob, VaultPaths } from 'core'
import type { VaultContext } from '../src/main/vault.js'

export type EngineId = 'claude' | 'codex'
export type HistoryTurn = { role: 'user' | 'assistant'; text: string; at?: string }
export type Attachments = { context: string; paths: string[]; evidencePaths: string[]; tools: AgentTool[] }

export const FROZEN = '2026-11-26T09:00:00+09:00'
export const GREETING = '안녕하세요'
export const MESSAGE_BOUND = 2_000
export const ATTACHMENT_BOUND = 120_000
export const TEAM_REPLY = 'Figma ships auto layout for slides https://figma.example/releases'
export const homeFolders = (): string[] => ['documents', 'desktop', 'downloads'].map(name => join(host.home, name))
export const host = { home: '', office: true, desktop: true, handlers: new Map<string, (...args: unknown[]) => unknown>() }

const stub = (): unknown => new Proxy(function () {}, { get: (_t, key) => typeof key === 'symbol' || key === 'then' ? undefined : stub(), apply: () => stub(), construct: () => stub() as object })
const stubbed = <T extends object>(known: T): T => new Proxy(known, { get: (t, key) => key in t ? t[key as keyof T] : typeof key === 'symbol' || key === 'then' ? undefined : stub(), has: () => true })

export const mocks = {
  electron: () => {
    const app = stubbed({ isPackaged: false, getPath: (name: string) => join(host.home, name), getAppPath: () => host.home, getName: () => 'Openus', getVersion: () => '0.0.0', getLocale: () => 'ko', on: () => undefined, once: () => undefined, whenReady: async () => undefined, isReady: () => true })
    const BrowserWindow = stubbed({ getAllWindows: () => [], getFocusedWindow: () => null })
    const ipcMain = stubbed({ handle: (name: string, run: (...args: unknown[]) => unknown) => { host.handlers.set(name, run) }, removeHandler: (name: string) => { host.handlers.delete(name) }, on: () => undefined })
    const module = stubbed({ app, ipcMain, BrowserWindow })
    return stubbed({ app, ipcMain, BrowserWindow, default: module })
  },
  office: (original: object) => ({ ...original, officeSupported: () => host.office, officeApps: () => host.office ? { excel: true, word: true, powerpoint: true, outlook: true } : null }),
  brain: (original: object) => ({ ...original, loadBrainConnections: async () => ({}), brainConnection: () => null, hasBrainConnection: () => false, codexProviderOverrides: () => [] }),
}

export function freezeDate(): void {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(FROZEN))
}

let counters: Record<EngineId, (job: ToolSessionJob) => number> | undefined
async function loadCounters(): Promise<void> {
  const [{ claudeFirstCallBytes }, { CodexEngine }] = await Promise.all([import('../src/main/engine-claude-session.js'), import('../src/main/engine-codex.js')])
  counters ??= { claude: claudeFirstCallBytes, codex: job => CodexEngine.prototype.firstCallBytes(job) }
}

export function recorder(id: EngineId, jobs: ToolSessionJob[], quick: string[] = []): Engine {
  return {
    id, desktopToolIsolation: true,
    firstCallBytes: (job: ToolSessionJob) => counters![id](job),
    detect: async () => ({ installed: true, loggedIn: true }),
    run: async function* () { yield { type: 'result', text: '' } },
    runTools: async (job: ToolSessionJob) => { jobs.push(job); await job.tools.find(tool => tool.name === 'hand_back')?.run({ items: [{ text: TEAM_REPLY, sources: ['https://figma.example/releases'] }], status: 'done' }); return { answer: TEAM_REPLY } },
    quick: async (prompt: string) => { quick.push(prompt); return { text: '' } },
  } as unknown as Engine
}

export const longMessage = (korean = true): string => (korean ? '이번 주 회의록을 정리해서 표로 만들어 줘. ' : 'Please sort this week\'s meeting notes into a table. ').repeat(200).slice(0, MESSAGE_BOUND).replace(/\s$/, '.')

export function historyAtCap(turns = 12): HistoryTurn[] {
  return Array.from({ length: turns }, (_, at) => at % 2 === 0
    ? { role: 'user' as const, text: `요청 ${at}: ${'지난 분기 매출 자료를 지역별로 나눠 비교해 줘. '.repeat(400)}`, at: new Date(Date.parse(FROZEN) - (turns - at) * 60_000).toISOString() }
    : { role: 'assistant' as const, text: `답 ${at}: ${'서울 12%, 부산 8%, 대구 5% 늘었어요. '.repeat(600)}`, at: new Date(Date.parse(FROZEN) - (turns - at) * 60_000).toISOString() })
}

export async function attachmentsAtBound(paths: VaultPaths): Promise<Attachments> {
  const { saveChatAttachment, readChatAttachments } = await import('../src/main/chat-attachments.js')
  const { ATTACHMENT_MAX_COUNT } = await import('../src/shared/attachments.js')
  const ids: string[] = []
  for (let at = 0; at < ATTACHMENT_MAX_COUNT; at++) ids.push((await saveChatAttachment(paths, `notes-${at}.txt`, new TextEncoder().encode('회의록 한 줄 요약입니다. '.repeat(5_000).slice(0, 60_000)))).id)
  return await readChatAttachments(paths, ids)
}

export async function scratchRoot(name: string): Promise<string> {
  const base = join(process.cwd(), 'tmp')
  await mkdir(base, { recursive: true })
  return await mkdtemp(join(base, `${name}-`))
}

export interface AppWorld {
  engineId: EngineId
  root: string
  paths: VaultPaths
  ctx: VaultContext
  bot: { id: string; name: string; primary?: boolean }
  channel: string
  engine: Engine
  jobs: ToolSessionJob[]
  quick: string[]
  team: ReturnType<typeof import('../src/main/team-runner.js')['teamRunner']>
  toolSet(input: { channel: string; native: ToolSessionJob['native']; computerUse: boolean; attachments: Attachments; primary?: boolean; named?: string }): Promise<AgentTool[]>
}

export async function appWorld(engineId: EngineId, root: string): Promise<AppWorld> {
  await loadCounters()
  const core = await import('core')
  const { updateBot } = await import('../../../packages/core/src/bots.js')
  const { teamRunner } = await import('../src/main/team-runner.js')
  const { fullMenu } = await import('../src/main/tool-kit.js')
  const { appCourier } = await import('../src/main/app-courier.js')
  const { taskOutputs } = await import('../src/main/file-work.js')
  const { workFolderFor, botNativeTools, commandSandbox } = await import('../src/main/native-tools.js')
  const { appFileHost } = await import('../src/main/file-host.js')
  const { appDesk } = await import('../src/main/desk-port.js')
  const { appOffice } = await import('../src/main/office-port.js')
  const { DesktopHost } = await import('../src/main/desktop-host.js')
  const { workEvidenceTools } = await import('../src/main/work-evidence.js')
  const { approvalsStore } = await import('../src/main/approvals.js')
  const { preferencesChat } = await import('../src/main/preferences-chat.js')
  const { WATCHABLE } = await import('../src/main/watch-files.js')
  const { connectorAddressRule, connectorClient, memorySecrets } = await import('../src/main/connectors.js')
  const connectors = connectorClient({ secrets: memorySecrets(), openBrowser: async () => undefined })
  const { friendDesk } = await import('../src/main/friends.js')
  vi.spyOn(DesktopHost, 'available').mockImplementation(() => host.desktop)
  host.home = join(root, 'home')
  await mkdir(host.home, { recursive: true })
  const paths = await core.initVault(join(root, 'vault'), { git: false })
  const made = await core.createBot(paths, { name: 'Openus' })
  const friends = friendDesk({ paths, secrets: memorySecrets(), transport: allowed => core.pairedTransport(core.pairedHub(), '10.156.0.1', allowed), answer: { engine: async () => undefined, owner: async () => 'cancel' } })
  const bot = await updateBot(paths, made.id, { primary: true })
  const jobs: ToolSessionJob[] = [], quick: string[] = []
  const engine = recorder(engineId, jobs, quick)
  const ctx = { paths, git: null, engines: [engine], store: { getAll: () => [], search: () => [], get: () => undefined } } as unknown as VaultContext
  const approvals = approvalsStore(host.home)
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined, busy: () => false })
  const offline = async (): Promise<never> => { throw new Error('offline') }
  const toolSet: AppWorld['toolSet'] = async input => {
    const { channel, native, attachments } = input
    const composed = new Set<string>(), turnId = 'turn'
    return fullMenu({
      paths, channel, log: () => undefined,
      courier: { ...appCourier({ askBeforePress: async () => 'approve', lane: channel, onLook: () => undefined, onAside: () => undefined }), fetchPage: offline },
      web: { batchReads: true, skillNotes: () => [], wallMet: () => undefined, searchTemplate: async () => null, runProcedure: async () => '', guided: false, learnSearch: async () => undefined },
      retrieve: async () => [],
      office: { outputs: taskOutputs(paths, async () => native?.cwd ?? await workFolderFor(paths, channel), composed, turnId), personal: input.named ?? '', assertActive: () => undefined },
      ...(channel.startsWith('bot-') ? { bot: { schedule: { list: async () => [], add: async () => { throw new Error('not here') }, remove: async () => false, watchable: WATCHABLE, ...(input.primary ? { duty: true as const } : {}) }, changed: () => undefined, said: () => '', kept: () => undefined } } : {}),
      files: { readable: [...attachments.paths], workFolder: native?.cwd ?? await workFolderFor(paths, channel), consent: { ask: async () => 'cancel', korean: () => true, made: composed, turn: turnId }, host: appFileHost },
      host: { activity: async () => null, notifications: async () => [], approvals, preferences: preferencesChat(ctx, approvals), confirm: async () => false, changed: () => undefined },
      evidence: workEvidenceTools(paths, channel),
      attachments: attachments.tools,
      team: { runner: team, kit: { engine, workdir: core.engineCwd(paths), guided: false, said: () => '', nativeFor: async lane => native && botNativeTools({ paths, channel: lane, member: lane, cwd: native.cwd, home: homeFolders(), commands: commandSandbox(engineId), mode: 'auto', attachedPaths: attachments.paths, ...(input.named ? { named: input.named } : {}), onStep: () => undefined, audit: () => undefined }), toolsFor: (lane, own) => toolSet({ ...input, channel: lane, native: own }) }, changed: () => undefined },
      apps: { desk: appDesk, office: appOffice, consent: { enabled: async () => input.computerUse, enable: async () => undefined, ask: async () => 'cancel' } },
      connectors: { client: connectors, allowed: connectorAddressRule(), named: () => input.named ?? '' },
      friends: { desk: friends, named: () => input.named ?? '' },
    })
  }
  return { engineId, root, paths, ctx, bot, channel: `bot-${bot.id}`, engine, jobs, quick, team, toolSet }
}

export interface LeadScene { message?: string; computerUse?: boolean; history?: HistoryTurn[]; attachments?: Attachments; report?: DelegatedTask }

export async function appLeadJob(world: AppWorld, scene: LeadScene = {}): Promise<{ job: ToolSessionJob; quick?: string }> {
  const core = await import('core')
  const { leadJobOptions, screenLine } = await import('../src/main/ipc.js')
  const { beginAnswer } = await import('../src/main/answer.js')
  const { botNativeTools, commandSandbox, workFolderFor } = await import('../src/main/native-tools.js')
  const { linkedOutputs, artifactDirectory } = await import('../src/main/file-work.js')
  const { readResume } = await import('../src/main/record-store.js')
  const { taskRecall } = await import('../src/main/bot-memory.js')
  const { workMapShortcuts } = await import('../src/main/work-map-job.js')
  const { workGuide } = await import('../src/main/work-guide-learn.js')
  const { skillShortlist } = await import('../src/main/meaning.js')
  const { threadKorean } = await import('../src/main/usage-limit.js')
  const { paths, bot, channel, engine, team, ctx } = world
  const report = scene.report
  const message = report ? core.continuationPrompt(report, 'report') : scene.message ?? GREETING
  const history = scene.history ?? []
  const attachments = scene.attachments ?? { context: '', paths: [], evidencePaths: [], tools: [] }
  const computerUse = scene.computerUse === true
  await core.syncPersonNote(paths)
  const memory = [await workGuide(paths), await workMapShortcuts(ctx), taskRecall(ctx.store, message)].filter(Boolean).join('\n\n')
  const onScreen = screenLine({ on: false }, undefined)
  const resume = (await readResume(paths, bot.id, history)).text
  const named = [message, ...history.filter(one => one.role === 'user').map(one => one.text)].join('\n')
  const native = await botNativeTools({ paths, channel, home: homeFolders(), cwd: await workFolderFor(paths, channel), commands: commandSandbox(world.engineId), mode: 'auto', attachedPaths: attachments.paths, named, onStep: () => undefined, audit: () => undefined })
  const earlierOutputs = await linkedOutputs(artifactDirectory(paths), history)
  const everyTool = await world.toolSet({ channel, native, computerUse, attachments, primary: bot.primary === true, named })
  const handedBack = core.employeesAnswer(report)
  const from = world.jobs.length, asked = world.quick.length
  const begun = beginAnswer({ paths, botId: bot.id, engine: team.leadEngine(channel, engine), history: history.map(turn => ({ role: turn.role, text: turn.text, ...(turn.at ? { at: turn.at } : {}) })) }, message, { internal: !!report, ack: { channel, korean: threadKorean(message, history), interactive: !report, limited: false, secret: false, engine: async () => engine, said: async () => [], show: () => undefined, hide: () => undefined } })
  try {
    await begun.run({
      ...leadJobOptions({ tools: everyTool, context: () => ({ handedBack, attachments: attachments.context, recovery: undefined, turn: undefined, team: team.note(channel), outputs: core.priorOutputLines(earlierOutputs), plan: false }), tokenBudget: undefined, skills: async () => await skillShortlist(core.annotateStaleCards(await core.listSkills(paths), await core.readSkillsLedger(paths), []), await core.readSkillsLedger(paths), message), reportTurn: !!report, resume, bot, guided: false, memory, onScreen, native }),
      onStep: () => undefined,
    })
  } finally { begun.end() }
  const quick = world.quick[asked]
  return { job: world.jobs[from]!, ...(quick ? { quick } : {}) }
}

export interface TeamJobs { reading: ToolSessionJob; maker: ToolSessionJob; handed: ToolSessionJob; task: DelegatedTask }

export async function teamJobs(world: AppWorld): Promise<TeamJobs> {
  const core = await import('core')
  const { botNativeTools, commandSandbox, workFolderFor } = await import('../src/main/native-tools.js')
  const { paths, bot, channel, team } = world
  const ask = '피그마 새 기능 조사하고 엑셀로 정리한 뒤 광고 문구 3개 뽑아줘'
  const created = await core.createTask(paths, ask, bot.id)
  await core.updateTask(paths, created.id, task => { task.state = 'running'; task.turns = 1 })
  const native = await botNativeTools({ paths, channel, home: homeFolders(), cwd: await workFolderFor(paths, channel), commands: commandSandbox(world.engineId), mode: 'auto', attachedPaths: [], named: ask, onStep: () => undefined, audit: () => undefined })
  const tools = await world.toolSet({ channel, native, computerUse: false, attachments: { context: '', paths: [], evidencePaths: [], tools: [] }, primary: true, named: ask })
  const from = world.jobs.length
  await core.teamTool(paths, () => undefined).run({ add: [{ name: 'Haneul', role: 'research' }, { name: 'Doyun', role: 'spreadsheets' }, { name: 'Bora', role: 'copy' }] }, { task: '' })
  await tools.find(one => one.name === 'assign')!.run({ ask, parts: [{ who: 'Haneul', brief: '피그마 새 기능 조사' }, { who: 'Doyun', brief: '피그마 새 기능 표를 엑셀 파일로 만들기', make: true }], then: { who: 'Bora', brief: '광고 문구를 3개 뽑기', after: 'Haneul' } }, { task: ask })
  const pick = (name: string) => world.jobs.slice(from).find(job => job.system.startsWith(`You are ${name},`))
  await vi.waitFor(() => { if (!pick('Haneul') || !pick('Doyun') || !pick('Bora')) throw new Error('teammates still starting') }, { timeout: 30_000, interval: 50 })
  await vi.waitFor(async () => { const task = (await core.listTasks(paths)).find(one => one.id === created.id); if (!task?.team?.members.every(m => ['done', 'failed', 'stopped', 'released'].includes(m.state))) throw new Error('parts still working') }, { timeout: 30_000, interval: 50 })
  await team.turnEnded(channel)
  const task = (await core.listTasks(paths)).find(one => one.id === created.id)!
  return { reading: pick('Haneul')!, maker: pick('Doyun')!, handed: pick('Bora')!, task }
}

export async function runnerLeadJob(engineId: EngineId, root: string, message = GREETING, history: HistoryTurn[] = []): Promise<{ job: ToolSessionJob; quick?: string; paths: VaultPaths }> {
  await loadCounters()
  const { answer, openWorld } = await import('../src/main/answer.js')
  const { fitMachine } = await import('../src/main/runner.js')
  const jobs: ToolSessionJob[] = [], quick: string[] = []
  const world = await openWorld(root, recorder(engineId, jobs, quick))
  await fitMachine(world, root, {}, [], () => undefined)
  world.history.push(...history)
  await answer(world, message)
  return { job: jobs[0]!, ...(quick[0] ? { quick: quick[0] } : {}), paths: world.paths }
}

export async function helperJob(engineId: EngineId, root: string, question = '부산 날씨'): Promise<ToolSessionJob> {
  await loadCounters()
  const core = await import('core')
  const { openWorld, worldTools } = await import('../src/main/answer.js')
  const { lookAsHelper } = await import('../src/main/helper-lanes.js')
  const { fitMachine } = await import('../src/main/runner.js')
  const jobs: ToolSessionJob[] = []
  const world = await openWorld(root, recorder(engineId, []))
  await fitMachine(world, root, {}, [], () => undefined)
  await lookAsHelper({ channel: `bot-${world.botId}`, engine: recorder(engineId, jobs), workdir: core.engineCwd(world.paths), guided: false, toolsFor: async () => worldTools(world, question), onStep: () => undefined }, question, 0)
  return jobs[0]!
}

export async function quickJob(message = GREETING, said: readonly string[] = []): Promise<{ system: string; prompt: string; tools: AgentTool[] }> {
  const core = await import('core')
  return { system: core.QUICK_BASE, prompt: core.promptFor('quick', { message, said }), tools: [core.HAND_OFF_TOOL as AgentTool] }
}

export async function friendJob(engineId: EngineId, root: string, question = '이번 주에 팀이 끝낸 일 알려줘'): Promise<ToolSessionJob> {
  await loadCounters()
  const core = await import('core')
  const { friendDesk } = await import('../src/main/friends.js')
  const { memorySecrets } = await import('../src/main/connectors.js')
  const hub = core.pairedHub(), jobs: ToolSessionJob[] = []
  const side = async (name: string, person: string, address: string, engine: Engine) => {
    const paths = await core.initVault(join(root, name), { git: false })
    await core.createBot(paths, { name })
    return friendDesk({ paths, secrets: memorySecrets(), person, loopback: true, transport: allowed => core.pairedTransport(hub, address, allowed), answer: { engine: async () => ({ engine, guided: false }), owner: async () => 'cancel' } })
  }
  const near = await side('톱밥', '소담', '127.0.0.1', recorder(engineId, [])), far = await side('대패', '누리', '127.0.0.2', recorder(engineId, jobs))
  try {
    const { link } = await near.invite() as { link: string }
    const { reply } = await far.accept(link) as { reply: string }
    await near.accept(reply)
    const [friend] = await near.rooms()
    await near.send(friend!.room, question)
    for (let waited = 0; !jobs.length && waited < 10_000; waited += 10) await new Promise(done => setTimeout(done, 10))
    return jobs[0]!
  } finally { await Promise.all([near.close(), far.close()]) }
}
