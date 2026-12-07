import { join } from 'node:path'
import { backgroundOpen, keptItem, preferences, calendarLine, CALLED_IN_MS, CALLED_IN_STEPS, calledIn, calledInTools, createBot, engineCwd, ESCALATE_TOOL, GREETING, historyFor, initVault, isUntitledBotName, listTasks, loadBotMemory, loadBots, memoryBlock, PERSON_MEMORY, readBotTranscript, readRuns, removeBotTask, runBot, readConnectors, RUNNING_JOB_TOOLS, teamContext, type AgentLoopResult, type AgentTool, type Bot, type ConnectorClient, type Engine, type NativeTools, type PreferenceHost, type PromptContext, type VaultPaths, type WebCourier, withMadeLinks } from 'core'
import type { Desk } from './friends.js'
import { approvalsStore } from './approvals.js'
import type { DeskPort } from './desktop-agent.js'
import { botNativeTools, commandSandbox, workFolderFor } from './native-tools.js'
import type { OfficePort } from './office-live.js'
import type { Ask } from './page-actions.js'
import { beginFirstLine, endFirstLine, firstLineReady, firstLineSpoke, firstLineState } from './first-line.js'
import { taskOutputs, taskRoot } from './file-work.js'
import { fetchPlainPage } from './plain-page.js'
import { fullMenu } from './tool-kit.js'
import { keepTask, peekFiles, WATCHABLE, type Peek } from './watch-files.js'
import { threadKorean } from './usage-limit.js'
import type { teamRunner } from './team-runner.js'

type LoopOptions = NonNullable<Parameters<typeof runBot>[2]>
type AckInputs = Parameters<typeof beginFirstLine>[0]

function selfOf(bot: Bot): NonNullable<PromptContext['self']> {
  const name = isUntitledBotName(bot.name.trim()) ? '' : bot.name.trim(), role = bot.primary ? '' : bot.label?.trim(), brief = bot.purpose.trim()
  return { ...(name ? { name } : {}), ...(name && role ? { role } : {}), ...(brief ? { brief } : {}) }
}

type Speaker = { id: string; name: string }
export interface Machine { desk: DeskPort; office: OfficePort; home: string[]; ask: Ask; onCommand(line: string): void; connectors: { client: ConnectorClient; allowed(address: string): string | undefined }; friends: Desk }
export interface World {
  added?: string[]
  paths: VaultPaths
  botId: string
  engine: Engine
  courier?: WebCourier
  history: (Omit<NonNullable<LoopOptions['history']>[number], 'by'> & { progress?: boolean; error?: string; result?: boolean; by?: Speaker; mentions?: string[] })[]
  team?: ReturnType<typeof teamRunner>
  room?: Speaker & { speaker: string }
  clock?(): Date
  machine?: Machine
  friends?: Pick<Desk, 'list'>
}

export const peekIn = (paths: VaultPaths): Peek => async watch => watch.tool === 'files' ? peekFiles(paths, watch.args['folder']) : null

export const laneOf = (world: Pick<World, 'botId' | 'room'>): string => world.room ? `${world.room.id}@${world.botId}` : world.botId

export interface AnswerTrace {
  message: string
  first?: { text: string; ms: number }
  steps: { line: string; ms: number }[]
  final: { text: string; ms: number }
  brief?: string
  escalated?: { why: string; said: string; ms: number }
  end: 'done' | 'stop'
  error?: string
}

export interface AnswerOptions extends Omit<LoopOptions, 'signal' | 'takeSteer' | 'onToken' | 'onReset' | 'onStep' | 'context' | 'skills'> {
  signal?: AbortSignal
  internal?: boolean
  waits?: boolean
  result?: boolean
  takeSteer?(): string[]
  tools?: AgentTool[]
  ack?: Partial<Omit<AckInputs, 'message' | 'workdir' | 'signal'>>
  context?(): PromptContext
  skills?(): Promise<NonNullable<LoopOptions['skills']>>
  onToken?(text: string, held: boolean): void
  onReset?(tool?: string): void
  onStep?(line: string): void
}

export interface Answered { trace: AnswerTrace; result?: AgentLoopResult; failure?: unknown }

export interface Answering {
  run(options?: Omit<AnswerOptions, 'signal' | 'ack'>): Promise<Answered>
  end(): void
}

const plainCourier: WebCourier = { fetchPage: (url, signal) => fetchPlainPage(url, signal, fetch) }

export async function openWorld(dir: string, engine: Engine, courier: WebCourier = plainCourier): Promise<World> {
  const paths = await initVault(join(dir, 'vault'), { git: false })
  const bot = await createBot(paths, { name: 'Openus' })
  return { paths, botId: bot.id, engine, courier, history: [] }
}

const quietPreferences: PreferenceHost = {
  autoStart: async () => {}, learning: async () => {}, rescanWork: async () => {}, apps: async () => [], setApp: async () => {}, reviewRules: async () => [], setReviewRule: async () => {}, audit: async () => [], exportLogs: async () => '',
  backup: { available: () => false, connected: async () => false, connect: async () => ({ ok: false }), disconnect: async () => {}, now: async () => {}, auto: async () => {} },
  stopComputerControl: () => {}, theme: async () => {},
}

const engineCommands = (engine: Engine): boolean => engine.id === 'claude' || engine.id === 'codex'

export async function commandsFor(world: World, channel: string, message: string, member?: { lead: string }): Promise<NativeTools | undefined> {
  const machine = world.machine
  if (!machine || !engineCommands(world.engine)) return undefined
  return botNativeTools({ paths: world.paths, channel, home: machine.home, ...(member ? { member: channel, cwd: await workFolderFor(world.paths, member.lead) } : {}), commands: commandSandbox(world.engine.id), mode: 'auto', named: message, ask: machine.ask, onStep: line => machine.onCommand(line), audit: () => {} })
}

function menuFor(world: World, channel: string, message: string, signal: AbortSignal | undefined, own?: NativeTools): AgentTool[] {
  const { paths, botId, machine } = world
  const lead = `bot-${laneOf(world)}`
  const workFolder = own?.cwd ?? join(taskRoot(paths), `bot-${botId}`)
  return fullMenu({
    paths,
    channel,
    courier: world.courier ?? plainCourier,
    retrieve: async () => [],
    log: () => {},
    bot: {
      schedule: {
        list: async () => (await loadBots(paths)).flatMap(bot => bot.tasks ?? []),
        runs: () => readRuns(paths),
        add: input => keepTask(paths, botId, input, peekIn(paths), world.clock?.()),
        watchable: WATCHABLE,
        ...(world.clock ? { now: world.clock } : {}),
        remove: async id => { const owner = (await loadBots(paths)).find(bot => bot.tasks?.some(task => task.id === id && keptItem(task))); if (owner) await removeBotTask(paths, owner.id, id); return !!owner },
      },
      changed: created => { if (created?.length) world.added = [...world.added ?? [], ...created] },
      said: () => message,
    },
    files: { readable: [], workFolder, consent: machine ? { ask: machine.ask } : {}, host: { app: { getPath: () => paths.workspace }, assertDesktopTurnNotStopped: () => signal?.throwIfAborted() } },
    ...(machine ? { office: { outputs: taskOutputs(paths, async () => workFolder, new Set(), lead), personal: message, assertActive: () => signal?.throwIfAborted() } } : {}),
    host: { activity: async () => null, notifications: async () => [], approvals: approvalsStore(paths.cache), preferences: preferences(quietPreferences), confirm: async () => false, changed: () => {} },
    ...(world.team ? { team: { runner: world.team, kit: { engine: world.engine, workdir: engineCwd(paths), guided: false, said: () => message, nativeFor: lane => commandsFor(world, lane, message, { lead: channel }), toolsFor: async (lane, native) => menuFor(world, lane, message, signal, native) }, changed: () => {} } } : {}),
    ...(machine ? { apps: { desk: machine.desk, office: machine.office, consent: { enabled: async () => true, enable: async () => {}, ask: machine.ask } }, connectors: { ...machine.connectors, named: () => message }, friends: { desk: machine.friends, named: () => message, card: what => machine.ask(what) } } : {}),
  })
}

export function worldTools(world: World, message: string, signal?: AbortSignal): AgentTool[] {
  return menuFor(world, `bot-${laneOf(world)}`, message, signal)
}

const firstApart = (trace: AnswerTrace): string | undefined => trace.first && !trace.final.text.trim().startsWith(trace.first.text.trim()) ? trace.first.text : undefined
const replyRow = (trace: AnswerTrace, result?: boolean, by?: Speaker, options?: string[]): World['history'][number] => ({ role: 'assistant', text: trace.final.text, ...(trace.error ? { error: trace.error } : {}), ...(result ? { result } : {}), ...(by ? { by } : {}), ...(options?.length ? { options } : {}) })

export async function answer(world: World, message: string, options: AnswerOptions = {}): Promise<Answered> {
  const { signal, ack, internal, waits, result, ...rest } = options
  const answering = beginAnswer(world, message, { ...(signal ? { signal } : {}), ...(ack ? { ack } : {}), ...(internal ? { internal } : {}), ...(waits ? { waits } : {}), ...(result ? { result } : {}) })
  try { return await answering.run(rest) } finally { answering.end() }
}

type FriendLine = { name: string; owner: string; connected: boolean }
export const friendsLine = (friends: readonly FriendLine[]): string => friends.length ? `Friends' bots, asked with ask_peer: ${friends.map(one => `${one.name} (${one.owner}'s bot, ${one.connected ? 'reachable now' : 'away'})`).join(', ')}.` : ''

export function beginAnswer(world: World, message: string, options: Pick<AnswerOptions, 'signal' | 'ack' | 'internal' | 'waits' | 'result'> = {}): Answering {
  const { paths, botId, room } = world
  const lane = laneOf(world)
  const engine = world.team?.leadEngine(`bot-${lane}`, world.engine) ?? world.engine
  const { signal, ack: asked = {}, internal, waits, result: resultRow } = options
  const by = room ? { id: botId, name: room.speaker } : undefined
  const history = historyFor(world.history.filter(one => !one.progress && !one.error), botId, room)
  if (!internal) world.history.push({ role: 'user', text: message })
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  const trace: AnswerTrace = { message, steps: [], final: { text: '', ms: 0 }, end: 'done' }
  const channel = asked.channel ?? `bot-${lane}`
  const korean = asked.korean ?? threadKorean(message, world.history)
  const turn = signal ?? new AbortController().signal
  let firstRow: World['history'][number] | undefined
  const shownFirst = () => { if (!trace.first) world.history.push(firstRow = { role: 'assistant', text: '', progress: true, ...(by ? { by } : {}) }) }
  const ack = (said: string, hide = asked.hide): ReturnType<typeof beginFirstLine> => {
    const begun = beginFirstLine({
      interactive: true, limited: false, secret: false, engine: async () => engine,
      ...asked, hide,
      channel, message: said, korean, workdir: engineCwd(paths), signal: turn,
      show: line => { shownFirst(); trace.first ??= { text: line, ms: ms() }; asked.show?.(line) },
    })
    firstLineReady(channel)
    return begun
  }
  const quick = ack(message)
  const run = async (options: Omit<AnswerOptions, 'signal' | 'ack'> = {}): Promise<Answered> => {
    const { takeSteer, tools, context, onToken, onReset, onStep, skills, native: offered, ...loop } = options
    let streamed = '', said = '', spoke = false, firstLine = false, result: AgentLoopResult | undefined, failure: unknown
    const heard: string[] = []
    const steer = takeSteer && ((): string[] => { const words = takeSteer(); heard.push(...words); if (words.length) void ack(words.at(-1)!, undefined); return words })
    let everyTool = tools ?? worldTools(world, message, signal), native = offered ?? (room ? undefined : await commandsFor(world, channel, message))
    let shortlist: LoopOptions['skills'], memory: string | undefined
    const lead = (role: 'work' | 'deep', notes: PromptContext, menu: AgentTool[], stop?: AbortSignal): Promise<AgentLoopResult> => {
      const ended = stop && signal ? AbortSignal.any([signal, stop]) : stop ?? signal
      return runBot({ engine, workdir: engineCwd(paths), tools: menu }, message, {
        guided: false,
        session: lane,
        history,
        ...loop,
        ...(memory ? { memory } : {}),
        ...(shortlist ? { skills: shortlist } : {}),
        role,
        ...(role === 'deep' ? { session: `${loop.session ?? lane}:deep` } : {}),
        ...(native ? { native } : {}),
        ...(ended ? { signal: ended } : {}),
        ...(steer ? { takeSteer: steer, firstLine: () => firstLineState(channel) } : {}),
        context: notes,
        onStep: line => { trace.steps.push({ line, ms: ms() }); onStep?.(line) },
        onToken: text => {
          const now = firstLineState(channel), hold = !heard.length && !!now && 'pending' in now
          if (!hold) {
            firstLineSpoke(channel)
            streamed += text
            const shown = streamed.trim()
            if (shown && (!trace.first || spoke) && !firstLine) {
              spoke = true
              shownFirst()
              trace.first = { text: shown.split('\n')[0]!, ms: trace.first?.ms ?? ms() }
              firstLine = shown.includes('\n')
            }
          }
          onToken?.(text, hold)
        },
        onReset: tool => { said = streamed.trim() || said; streamed = ''; onReset?.(tool) },
      })
    }
    try {
      const decided = await quick
      if (decided) trace.brief = decided.brief
      shortlist = skills ? await skills() : undefined
      memory = [memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, botId), message), loop.memory].filter(Boolean).join('\n\n') || undefined
      const up = firstLineState(channel)
      const jobs = await listTasks(paths)
      if (waits && jobs.some(job => job.botId === botId && job.state === 'running' && backgroundOpen(job))) { everyTool = everyTool.filter(tool => RUNNING_JOB_TOOLS.includes(tool.name)); native = undefined }
      const roster = await teamContext(paths, botId, jobs, new Set(answering.keys()))
      const me = (await loadBots(paths)).find(bot => bot.id === botId)
      const services = everyTool.some(tool => tool.name === 'use_connector') ? (await readConnectors(paths)).map(one => one.name) : []
      const desk = world.friends ?? world.machine?.friends
      const friends = desk && everyTool.some(tool => tool.name === 'ask_peer') ? friendsLine((await desk.list())['friends'] as FriendLine[]) : ''
      const notes: PromptContext = { ...context?.(), ...(me ? { self: { ...selfOf(me), ...(room ? { calledIn: true } : {}) } } : {}), ...(roster ? { roster } : {}), ...(services.length ? { services } : {}), ...(friends ? { friends } : {}), calendar: calendarLine(), ...(up ? { firstLine: up } : {}) }
      const handed = new AbortController()
      const escalate: AgentTool = { ...ESCALATE_TOOL, facts: true, run: async args => { trace.escalated = { why: String(args['why'] ?? ''), said: streamed.trim() || said, ms: ms() }; handed.abort(); return 'Passed on.' } }
      try { result = loop.role === 'deep' ? await lead('deep', notes, everyTool) : await lead('work', notes, [...everyTool, escalate], handed.signal) }
      catch (cause) {
        const passed = trace.escalated
        if (!passed || signal?.aborted) throw cause
        streamed = ''
        result = await lead('deep', { ...notes, ...(passed.said ? { firstLine: { shown: passed.said } } : {}), escalated: { why: passed.why, heard } }, everyTool)
      }
      result = { ...result, answer: withMadeLinks(result.answer.trim() ? result.answer : streamed.trim(), result.steps.map(step => step.observation), message) }
      trace.final = { text: result.answer, ms: ms() }
    } catch (cause) {
      failure = cause
      trace.final = { text: streamed, ms: ms() }
      if (!signal?.aborted) trace.error = cause instanceof Error ? cause.message : String(cause)
    }
    if (!trace.first && trace.final.text.trim()) trace.first = { text: trace.final.text.trim().split('\n')[0]!, ms: trace.final.ms }
    if (signal?.aborted) trace.end = 'stop'
    const apart = firstApart(trace)
    if (firstRow && apart) firstRow.text = apart
    const choices = result?.asked ? result.options : undefined
    if (firstRow && !apart) world.history.splice(world.history.indexOf(firstRow), 1, replyRow(trace, resultRow, by, choices))
    else world.history.push(replyRow(trace, resultRow, by, choices))
    return { trace, ...(result ? { result } : { failure }) }
  }
  return { run, end: () => endFirstLine(channel) }
}

export interface CallInOptions {
  signal?: AbortSignal
  heard?(called: Bot[]): Promise<void> | void
  each?(bot: Bot, world: World): Promise<Pick<AnswerOptions, 'tools' | 'ack' | 'onToken' | 'onReset' | 'onStep'>> | Pick<AnswerOptions, 'tools' | 'ack' | 'onToken' | 'onReset' | 'onStep'>
}

export interface CalledAnswer extends Answered { rows: World['history'] }

const answering = new Map<string, number>()
const hold = (id: string, by: number): void => { const left = (answering.get(id) ?? 0) + by; if (left > 0) answering.set(id, left); else answering.delete(id) }

export async function callIn(world: World, message: string, options: CallInOptions = {}): Promise<{ called: Bot[]; answers: Promise<CalledAnswer>[] } | undefined> {
  const bots = await loadBots(world.paths)
  const called = calledIn(message, bots, world.botId)
  if (!called.length) return undefined
  const roomName = bots.find(bot => bot.id === world.botId)?.name.trim() ?? ''
  await options.heard?.(called)
  const prepared = await Promise.all(called.map(async bot => {
    const speaking: World = { ...world, botId: bot.id, room: { id: world.botId, name: roomName, speaker: bot.name.trim() } }
    return { speaking, own: await options.each?.(bot, speaking) ?? {} }
  }))
  const before = new Set(world.history)
  for (const bot of called) hold(bot.id, 1)
  const answers = prepared.map(async ({ speaking, own }) => {
    const signal = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(CALLED_IN_MS)])
    const done = await answer(speaking, message, { ...own, internal: true, signal, role: 'deep', maxCalls: CALLED_IN_STEPS, tools: calledInTools(own.tools ?? worldTools(speaking, message, signal)) }).finally(() => hold(speaking.botId, -1))
    const rows = world.history.filter(row => !before.has(row) && row.by?.id === speaking.botId)
    if (!options.signal?.aborted) return { ...done, rows }
    for (const row of rows) world.history.splice(world.history.indexOf(row), 1)
    return { ...done, rows: [] }
  })
  world.history.push({ role: 'user', text: message, mentions: called.map(bot => bot.id) })
  return { called, answers }
}

const greeting = new Set<string>()

export async function greet(world: Pick<World, 'paths' | 'engine' | 'courier'>, botId: string, keep: (row: World['history'][number]) => Promise<void>): Promise<void> {
  if (greeting.has(botId)) return
  greeting.add(botId)
  try {
    const bot = (await loadBots(world.paths)).find(one => one.id === botId)
    if (!bot || bot.primary || (await readBotTranscript(world.paths, botId, 1)).length) return
    const own: World = { paths: world.paths, botId, engine: world.engine, ...(world.courier ? { courier: world.courier } : {}), history: [] }
    const { trace } = await answer(own, GREETING, { internal: true, ack: { interactive: false }, tools: worldTools(own, GREETING).filter(tool => tool.name === 'ask_person') })
    const row = own.history.at(-1)
    if (!trace.error && row?.role === 'assistant' && row.text.trim() && !(await readBotTranscript(world.paths, botId, 1)).length) await keep(row)
  } finally { greeting.delete(botId) }
}
