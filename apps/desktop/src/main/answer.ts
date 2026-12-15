import { join } from 'node:path'
import { backgroundOpen, handOverFirst, jobFacts, keptItem, preferences, calendarLine, CALLED_IN_MS, CALLED_IN_STEPS, calledIn, calledInTools, BUILD_TOOL, createBot, engineCwd, GREETING, historyFor, initVault, isUntitledBotName, listTasks, loadBotMemory, loadBots, memoryBlock, PERSON_MEMORY, readBotTranscript, readRuns, removeBotTask, runBot, readConnectors, RUNNING_JOB_TOOLS, teamContext, type AgentLoopResult, type AgentTool, type Bot, type ConnectorClient, type Engine, type NativeTools, type Persona, type PreferenceHost, type PromptContext, type VaultPaths, type WebCourier, withMadeLinks } from 'core'
import type { Desk } from './friends.js'
import { approvalsStore } from './approvals.js'
import type { DeskPort } from './desktop-agent.js'
import { botNativeTools, commandSandbox } from './native-tools.js'
import type { OfficePort } from './office-live.js'
import type { Ask } from './page-actions.js'
import { taskOutputs, taskRoot } from './file-work.js'
import { fetchPlainPage } from './plain-page.js'
import { chatMenu, fullMenu } from './tool-kit.js'
import { threadKorean } from './usage-limit.js'
import { keepTask, peekFiles, WATCHABLE, type Peek } from './watch-files.js'
import type { teamRunner } from './team-runner.js'

type LoopOptions = NonNullable<Parameters<typeof runBot>[2]>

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
  built?: { what: string; said: string; ms: number }
  end: 'done' | 'stop'
  error?: string
}

export interface AnswerOptions extends Omit<LoopOptions, 'signal' | 'takeSteer' | 'onToken' | 'onReset' | 'onStep' | 'context' | 'skills'> {
  signal?: AbortSignal
  internal?: boolean
  waits?: boolean
  result?: boolean
  scheduled?: boolean
  takeSteer?(): string[]
  tools?: AgentTool[]
  context?(): PromptContext
  skills?(): Promise<NonNullable<LoopOptions['skills']>>
  onToken?(text: string): void
  onReset?(tool?: string): void
  onStep?(line: string): void
  teammate?: Persona
}

export interface Answered { trace: AnswerTrace; result?: AgentLoopResult; failure?: unknown }

export function whenReady<T>(work: Promise<T>): () => T | undefined {
  let value: T | undefined
  void work.then(done => { value = done }, () => undefined)
  return () => value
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
  theme: async () => {},
}

const engineCommands = (engine: Engine): boolean => engine.id === 'claude' || engine.id === 'codex'

export async function commandsFor(world: World, channel: string, message: string): Promise<NativeTools | undefined> {
  const machine = world.machine
  if (!machine || !engineCommands(world.engine)) return undefined
  return botNativeTools({ paths: world.paths, channel, home: machine.home, commands: commandSandbox(world.engine.id), mode: 'auto', named: message, ask: machine.ask, onStep: line => machine.onCommand(line), audit: () => {} })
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
    ...(world.team ? { team: { runner: world.team, kit: { engine: world.engine, workdir: engineCwd(paths), guided: false, said: () => message, toolsFor: async lane => menuFor(world, lane, message, signal) }, changed: () => {} } } : {}),
    ...(machine ? { apps: { desk: machine.desk, office: machine.office, ask: machine.ask }, connectors: { ...machine.connectors, named: () => message }, friends: { desk: machine.friends, named: () => message, card: what => machine.ask(what) } } : {}),
  })
}

export function worldTools(world: World, message: string, signal?: AbortSignal): AgentTool[] {
  return menuFor(world, `bot-${laneOf(world)}`, message, signal)
}

const UNASKED_CHANGE = JSON.stringify({ changed: false, reason: 'The person has said nothing new in this step, so the job runs on as it stands.' })
export const KOREAN_THREAD = 'They write in Korean: every sentence you write is Korean, also the one short sentence before a tool call.'
const firstApart = (trace: AnswerTrace): string | undefined => trace.first && !trace.final.text.trim().startsWith(trace.first.text.trim()) ? trace.first.text : undefined
const replyRow = (trace: AnswerTrace, result?: boolean, by?: Speaker, options?: string[]): World['history'][number] => ({ role: 'assistant', text: trace.final.text, ...(trace.error ? { error: trace.error } : {}), ...(result ? { result } : {}), ...(by ? { by } : {}), ...(options?.length ? { options } : {}) })

export async function answer(world: World, message: string, options: AnswerOptions = {}): Promise<Answered> {
  const { paths, botId, room } = world
  const lane = laneOf(world)
  const engine = world.team?.leadEngine(`bot-${lane}`, world.engine) ?? world.engine
  const { signal, internal, waits, scheduled, result: resultRow, takeSteer, tools, context, onToken, onReset, onStep, skills, native: offered, teammate, ...loop } = options
  const by = room ? { id: botId, name: room.speaker } : undefined
  const history = historyFor(world.history.filter(one => !one.progress && !one.error), botId, room)
  const asked = { role: 'user' as const, text: message }
  if (!internal) world.history.push(asked)
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  const trace: AnswerTrace = { message, steps: [], final: { text: '', ms: 0 }, end: 'done' }
  const channel = `bot-${lane}`
  const shortlist = whenReady(skills ? skills() : Promise.resolve(undefined))
  let firstRow: World['history'][number] | undefined
  let streamed = '', said = '', firstDone = false, result: AgentLoopResult | undefined, failure: unknown
  const heard: string[] = []
  const steer = takeSteer && ((): string[] => { const words = takeSteer(); heard.push(...words); return words })
  let everyTool = tools ?? worldTools(world, message, signal), native = offered ?? (room || teammate ? undefined : await commandsFor(world, channel, message))
  let memory: string | undefined
  const handOver = handOverFirst()
  const step = (role: NonNullable<LoopOptions['role']>, notes: PromptContext, menu: AgentTool[], commands?: NativeTools, stop?: AbortSignal): Promise<AgentLoopResult> => {
    const ended = stop && signal ? AbortSignal.any([signal, stop]) : stop ?? signal
    const picked = shortlist()
    return runBot({ engine, workdir: engineCwd(paths), tools: menu.map(handOver) }, message, {
      guided: false,
      session: lane,
      history,
      ...loop,
      ...(teammate ? { persona: teammate } : {}),
      ...(memory ? { memory } : {}),
      ...(picked ? { skills: picked } : {}),
      role,
      ...(role === 'build' ? { session: `${loop.session ?? lane}:build` } : {}),
      ...(commands ? { native: commands } : {}),
      ...(ended ? { signal: ended } : {}),
      ...(steer ? { takeSteer: steer } : {}),
      owed: handOver.owed,
      context: notes,
      onStep: line => { trace.steps.push({ line, ms: ms() }); onStep?.(line) },
      onToken: text => {
        streamed += text
        const shown = streamed.trim()
        if (shown && !firstDone) {
          if (!trace.first) world.history.push(firstRow = { role: 'assistant', text: '', progress: true, ...(by ? { by } : {}) })
          trace.first = { text: shown.split('\n')[0]!, ms: trace.first?.ms ?? ms() }
          firstDone = shown.includes('\n')
        }
        onToken?.(text)
      },
      onReset: tool => { said = streamed.trim() || said; streamed = ''; if (trace.first) firstDone = true; onReset?.(tool) },
    })
  }
  try {
    const jobs = await listTasks(paths)
    if (waits && jobs.some(job => job.botId === botId && job.state === 'running' && backgroundOpen(job))) { everyTool = everyTool.filter(tool => RUNNING_JOB_TOOLS.includes(tool.name)).map(tool => ({ ...tool, run: (args, ctx) => heard.length ? tool.run(args, ctx) : Promise.resolve(UNASKED_CHANGE) })); native = undefined }
    const leadNotes = async (): Promise<PromptContext> => {
      memory = [memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, botId), message), loop.memory].filter(Boolean).join('\n\n') || undefined
      const roster = await teamContext(paths, botId, jobs, new Set(answering.keys()))
      const handedOut = internal ? '' : jobFacts(jobs, botId)
      const me = (await loadBots(paths)).find(bot => bot.id === botId)
      const services = everyTool.some(tool => tool.name === 'use_connector') ? (await readConnectors(paths)).map(one => one.name) : []
      const desk = world.friends ?? world.machine?.friends
      const friends = desk && everyTool.some(tool => tool.name === 'ask_peer') ? friendsLine((await desk.list())['friends'] as FriendLine[]) : ''
      return { ...context?.(), ...(me ? { self: { ...selfOf(me), ...(room ? { calledIn: true } : {}) } } : {}), ...(roster || handedOut ? { roster: [roster, handedOut].filter(Boolean).join('\n\n') } : {}), ...(services.length ? { services } : {}), ...(friends ? { friends } : {}), calendar: [calendarLine(), ...(threadKorean(internal ? '' : message, world.history) ? [KOREAN_THREAD] : [])].join('\n') }
    }
    const notes = teammate ? {} : await leadNotes()
    const chat = chatMenu(everyTool)
    const handed = new AbortController()
    const build: AgentTool = { ...BUILD_TOOL, effect: 'act', facts: true, run: async args => { trace.built = { what: String(args['what'] ?? ''), said: streamed.trim() || said, ms: ms() }; handed.abort(); return 'Passed on.' } }
    try {
      if (loop.role && loop.role !== 'lead') result = await step(loop.role, notes, everyTool, native)
      else result = await step('lead', notes, chat.length < everyTool.length || native ? [...chat, build] : chat, undefined, handed.signal)
    } catch (cause) {
      const passed = trace.built
      if (!passed || signal?.aborted) throw cause
      streamed = ''
      firstDone = true
      result = await step('build', { ...notes, build: { what: passed.what, said: passed.said, heard } }, everyTool, native)
    }
    const draft = result.answer.trim() ? result.answer : streamed.trim()
    result = { ...result, answer: scheduled && !draft ? '' : withMadeLinks(draft, result.steps.map(one => one.observation), message) }
    trace.final = { text: result.answer, ms: ms() }
  } catch (cause) {
    failure = cause
    trace.final = { text: streamed, ms: ms() }
    if (!signal?.aborted) trace.error = cause instanceof Error ? cause.message : String(cause)
  }
  if (!trace.first && trace.final.text.trim()) trace.first = { text: trace.final.text.trim().split('\n')[0]!, ms: trace.final.ms }
  if (signal?.aborted) trace.end = 'stop'
  if (scheduled && !trace.error && !trace.final.text.trim() && !result?.files?.length) {
    world.history.splice(0, world.history.length, ...world.history.filter(row => row !== asked && row !== firstRow))
    return { trace, ...(result ? { result } : { failure }) }
  }
  const apart = firstApart(trace)
  if (firstRow && apart) firstRow.text = apart
  const choices = result?.asked ? result.options : undefined
  if (firstRow && !apart) world.history.splice(world.history.indexOf(firstRow), 1, replyRow(trace, resultRow, by, choices))
  else world.history.push(replyRow(trace, resultRow, by, choices))
  return { trace, ...(result ? { result } : { failure }) }
}

type FriendLine = { name: string; owner: string; connected: boolean }
export const friendsLine = (friends: readonly FriendLine[]): string => friends.length ? `Friends' bots, asked with ask_peer: ${friends.map(one => `${one.name} (${one.owner}'s bot, ${one.connected ? 'reachable now' : 'away'})`).join(', ')}.` : ''

export interface CallInOptions {
  signal?: AbortSignal
  heard?(called: Bot[]): Promise<void> | void
  each?(bot: Bot, world: World): Promise<Pick<AnswerOptions, 'tools' | 'onToken' | 'onReset' | 'onStep'>> | Pick<AnswerOptions, 'tools' | 'onToken' | 'onReset' | 'onStep'>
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
    const done = await answer(speaking, message, { ...own, internal: true, signal, role: 'teammate', maxCalls: CALLED_IN_STEPS, tools: calledInTools(own.tools ?? worldTools(speaking, message, signal)) }).finally(() => hold(speaking.botId, -1))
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
    const { trace } = await answer(own, GREETING, { internal: true, tools: [] })
    const row = own.history.at(-1)
    if (!trace.error && row?.role === 'assistant' && row.text.trim() && !(await readBotTranscript(world.paths, botId, 1)).length) await keep(row)
  } finally { greeting.delete(botId) }
}
