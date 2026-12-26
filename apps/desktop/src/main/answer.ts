import { place, type Place } from '../shared/place.js'
import { mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { renameWithRetry, priorOutputLines, SETTLES_AT_ONCE, WEB_READS, mentionRoster, mentions, peerRoster, readFriends, backgroundOpen, endsWords, ENDS_WORDS, SAYS, handOverFirst, isGroupRoom, readRooms, jobFacts, keptItem, pauseKept, preferences, calendarLine, BUILD_TOOL, createBot, engineCwd, GREETING, historyFor, initVault, isUntitledBotName, listTasks, loadBotMemory, loadBots, memoryBlock, PERSON_MEMORY, readBotTranscript, readRuns, removeBotTask, runBot, readConnectors, RUNNING_JOB_TOOLS, teamContext, type AgentLoopResult, type AgentTool, type Bot, type ConnectorClient, type Engine, type NativeTools, type Persona, type PreferenceHost, type PromptContext, type VaultPaths, type WebCourier, withMadeLinks } from 'core'
import type { Desk } from './friends.js'
import { approvalsStore } from './approvals.js'
import type { DeskPort } from './desktop-agent.js'
import { botNativeTools, commandSandbox } from './native-tools.js'
import type { OfficePort } from './office-live.js'
import type { Ask } from './page-actions.js'
import { taskOutputs, taskRoot } from './file-work.js'
import { fetchPlainPage } from './plain-page.js'
import { chatMenu, fullMenu, reachable } from './tool-kit.js'
import { readsIn } from '../shared/reads-korean.js'
import { spokenIn } from './task-closing.js'
import { keepTask, peekFiles, WATCHABLE, type Peek } from './watch-files.js'
import type { MakeJob, teamRunner } from './team-runner.js'
import { partStep } from './turn-state.js'

type LoopOptions = NonNullable<Parameters<typeof runBot>[2]>

function selfOf(bot: Bot): NonNullable<PromptContext['self']> {
  const name = isUntitledBotName(bot.name.trim()) ? '' : bot.name.trim(), role = bot.primary ? '' : bot.label?.trim(), brief = bot.purpose.trim()
  return { ...(name ? { name } : {}), ...(name && role ? { role } : {}), ...(brief && brief !== name && brief !== role ? { brief } : {}) }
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

export const placeOfWorld = (world: Pick<World, 'botId' | 'room'>): Place => place(world.room?.id ?? world.botId, world.botId)

export interface AnswerTrace {
  message: string
  first?: { text: string; ms: number }
  steps: { line: string; ms: number }[]
  final: { text: string; ms: number }
  end: 'done' | 'stop'
  error?: string
}

export interface AnswerOptions extends Omit<LoopOptions, 'signal' | 'takeSteer' | 'onToken' | 'onReset' | 'onStep' | 'context' | 'skills' | 'session'> {
  signal?: AbortSignal
  internal?: boolean
  waits?: boolean
  result?: boolean
  scheduled?: boolean
  pass?: boolean
  takeSteer?(): string[]
  tools?: AgentTool[]
  context?(): PromptContext
  skills?(): Promise<NonNullable<LoopOptions['skills']>>
  onToken?(text: string): void
  onReset?(tool?: string): void
  onStep?(line: string): void
  onFirst?(text: string): Promise<void>
  teammate?: Persona
  language?: string
}

export interface Answered { trace: AnswerTrace; result?: AgentLoopResult; failure?: unknown; first?: string; delegated?: true; passed?: true }

const OPENING_CHARS = 60
const REWRITES = 2
const PAST_LINE = /\n\s*\S/
const PARAGRAPH_END = /\n[ \t]*\n\s*/
const pastOpening = (text: string): boolean => text.length > OPENING_CHARS || /[.!?。…]\s+\S/.test(text) || PAST_LINE.test(text)
const PARTS_OUT = JSON.stringify({ refused: { reason: 'parts-out', work: 'the parts of this job are with the teammates and helpers now; their one result comes here by itself' } })
const PASS_TOOL = { name: 'pass', description: 'Another member here is plainly the one this message is for: end your turn, and nothing of yours is shown.', argsSchema: { type: 'object', properties: {} } }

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

export async function makePart(world: World, message: string, job: MakeJob, tools: AgentTool[], native?: NativeTools): Promise<AgentLoopResult> {
  const own: World = { ...world, history: [] }
  delete own.team
  const ran = await answer(own, message, { internal: true, role: 'build', language: spokenIn(world.history, message), tools, ...(native ? { native } : {}), signal: job.signal, tokenBudget: job.tokenBudget, onStart: job.onStart, onToken: job.onToken, onStep: job.onStep, onUsage: job.onUsage, onObservation: job.onObservation, waitingForPerson: job.waitingForPerson, takeSteer: job.takeSteer, steered: job.steered, context: () => ({ build: { what: job.what }, outputs: priorOutputLines(job.resumed?.made ?? []) }) })
  if (!ran.result) throw ran.failure
  return ran.result
}

function menuFor(world: World, channel: string, message: string, signal: AbortSignal | undefined, own?: NativeTools): AgentTool[] {
  const { paths, botId, machine } = world
  const lead = placeOfWorld(world).channel
  const workFolder = own?.cwd ?? join(taskRoot(paths), lead)
  return fullMenu({
    paths,
    channel,
    courier: world.courier ?? plainCourier,
    retrieve: async () => [],
    log: () => {},
    bot: {
      schedule: {
        list: async () => (await loadBots(paths)).flatMap(bot => (bot.tasks ?? []).map(task => ({ ...task, owner: bot.name }))),
        runs: () => readRuns(paths),
        add: input => keepTask(paths, botId, input, peekIn(paths), world.clock?.()),
        watchable: WATCHABLE,
        ...(world.clock ? { now: world.clock } : {}),
        remove: async id => { const owner = (await loadBots(paths)).find(bot => bot.tasks?.some(task => task.id === id && keptItem(task))); if (owner) await removeBotTask(paths, owner.id, id); return !!owner },
        change: async (id, to) => to !== 'run' && pauseKept(paths, id, to === 'pause', world.clock?.() ?? new Date()),
      },
      changed: created => { if (created?.length) world.added = [...world.added ?? [], ...created] },
      said: () => message,
      here: () => world.room?.id ?? botId,
      rooms: () => {},
    },
    files: { readable: [], workFolder, consent: machine ? { ask: machine.ask } : {}, host: { app: { getPath: () => paths.workspace }, assertDesktopTurnNotStopped: () => signal?.throwIfAborted(), trash: async path => { await mkdir(join(paths.cache, 'trash'), { recursive: true }); await renameWithRetry(path, join(paths.cache, 'trash', `${Date.now()}-${basename(path)}`)) } } },
    ...(machine ? { office: { outputs: taskOutputs(paths, async () => workFolder, new Set(), lead), assertActive: () => signal?.throwIfAborted() } } : {}),
    host: { activity: async () => null, notifications: async () => [], approvals: approvalsStore(paths.cache), preferences: preferences(quietPreferences), confirm: async () => false, changed: () => {} },
    ...(world.team ? { team: { runner: world.team, kit: { engine: world.engine, workdir: engineCwd(paths), guided: false, said: () => message, toolsFor: async lane => menuFor(world, lane, message, signal), make: job => makePart(world, job.resumed?.prompt ?? message, job, menuFor(world, job.lane, message, job.signal, own), own) }, changed: () => {} } } : {}),
    ...(machine ? { apps: { desk: machine.desk, office: machine.office, ask: machine.ask, engine: world.engine, step: () => {}, language: spokenIn(world.history, message) }, connectors: { ...machine.connectors, named: () => message }, friends: { desk: machine.friends, named: () => message, card: what => machine.ask(what) } } : {}),
  })
}

export function worldTools(world: World, message: string, signal?: AbortSignal, native?: NativeTools): AgentTool[] {
  return menuFor(world, placeOfWorld(world).channel, message, signal, native)
}

const UNASKED_CHANGE = JSON.stringify({ changed: false, reason: 'The person has said nothing new in this step, so the job runs on as it stands.' })
const firstApart = (trace: AnswerTrace): string | undefined => trace.first && !trace.final.text.trim().startsWith(trace.first.text.trim()) ? trace.first.text : undefined
const replyRow = (trace: AnswerTrace, result?: boolean, by?: Speaker, options?: string[]): World['history'][number] => ({ role: 'assistant', text: trace.final.text, ...(trace.error ? { error: trace.error } : {}), ...(result ? { result } : {}), ...(by ? { by } : {}), ...(options?.length ? { options } : {}) })

export async function answer(world: World, message: string, options: AnswerOptions = {}): Promise<Answered> {
  const { paths, botId, room } = world
  const { lane, channel } = placeOfWorld(world)
  const engine = world.team?.leadEngine(channel, world.engine) ?? world.engine
  const { signal, internal, waits, scheduled, pass, result: resultRow, takeSteer, steered, tools, context, onToken, onReset, onStep, onFirst, skills, native: offered, teammate, language = spokenIn(world.history, options.internal ? '' : message), ...loop } = options
  const by = room ? { id: botId, name: room.speaker } : undefined
  const history = historyFor(world.history.filter(one => !one.progress && !one.error), botId, room)
  const asked = { role: 'user' as const, text: message }
  if (!internal) world.history.push(asked)
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  const trace: AnswerTrace = { message, steps: [], final: { text: '', ms: 0 }, end: 'done' }
  const shortlist = whenReady(skills ? skills() : Promise.resolve(undefined))
  let firstRow: World['history'][number] | undefined
  let streamed = '', said = '', out = false, sent = 0, flowing = false, stuck = false, storing = false, seenAt: number | undefined, firstDone = false, result: AgentLoopResult | undefined, failure: unknown
  let first: string | undefined, unread = false, firstKept: Promise<void> = Promise.resolve(), delegations = 0, nothingToAdd = false
  let opening: { text: string; quiet: boolean } | undefined
  let opened = false, replying = false
  const openWith = (): void => {
    const { text } = opening!
    opening = undefined
    opened = true
    seenAt ??= ms()
    if (onFirst) { first = text; storing = true; firstKept = onFirst(text).finally(() => { storing = false }) }
    else if (!out) onToken?.(text)
  }
  const letOut = (text: string): void => { seenAt ??= ms(); onToken?.(text) }
  const flow = (): void => {
    while (!stuck) {
      const rest = streamed.slice(sent), end = PARAGRAPH_END.exec(rest)
      if (flowing) {
        const upto = end ? end.index + end[0].length : rest.length - (/\n\s*$/.exec(rest)?.[0].length ?? 0)
        if (upto) { out = true; letOut(rest.slice(0, upto)); sent += upto }
        if (!end) return
        flowing = false
      } else {
        const paragraph = end ? rest.slice(0, end.index) : rest
        if (!end && !pastOpening(paragraph.trim())) return
        if (readsIn(paragraph, language)) flowing = true
        else if (end) stuck = true
        else return
      }
    }
  }
  const unheard = !!internal || !!teammate || !!resultRow || !!room && isGroupRoom(room.id)
  const sayFirst = (words: unknown): void => {
    const text = typeof words === 'string' ? words.trim() : ''
    if (unheard || !text || opened && !replying || out || opening && !opening.quiet || !readsIn(text, language)) return
    if (!opened) {
      if (!firstRow) world.history.push(firstRow = { role: 'assistant', text: '', progress: true, ...(by ? { by } : {}) })
      trace.first = { text, ms: ms() }
      firstDone = true
      unread = false
    }
    replying = false
    opening = { text, quiet: false }
    openWith()
  }
  const handedOff = (): boolean => first !== undefined && (!heard.length || !replying) && delegations > 0
  const handing: Promise<void>[] = []
  const heard: string[] = []
  const partsOut = async (): Promise<boolean> => { await Promise.all(handing); return delegations > 0 && !heard.length }
  const withOthers = (tool: AgentTool): boolean => !teammate && WEB_READS.has(tool.name)
  const kept = (tool: AgentTool): AgentTool => ({ ...tool, run: async (args, ctx) => {
    if (SAYS.has(tool.name)) sayFirst(args['say'])
    await firstKept
    if (withOthers(tool) && await partsOut()) return PARTS_OUT
    const fact = tool.run(args, ctx)
    if (ENDS_WORDS.has(tool.name) || tool.name === 'team') handing.push(fact.then(said => { if (!endsWords(tool.name, said)) return; delegations++; if (opening?.quiet && !unheard) { opening.quiet = false; openWith() } }, () => undefined))
    return fact
  }, ...(tool.runRich ? { runRich: async (args, ctx) => { await firstKept; return withOthers(tool) && await partsOut() ? { text: PARTS_OUT } : tool.runRich!(args, ctx) } } : {}) })
  const steer = takeSteer && !resultRow && ((): string[] => { const words = takeSteer(); heard.push(...words); if (words.length) replying = true; return words })
  let native = resultRow ? undefined : offered ?? (room || teammate ? undefined : await commandsFor(world, channel, message)), everyTool = resultRow ? [] : await reachable(paths, tools ?? worldTools(world, message, signal, native))
  let memory: string | undefined
  const handOver = handOverFirst(!teammate)
  let rewrites = 0, rewriting = false, rewrote = false
  const owed = (): string | undefined => {
    rewriting = false
    const fact = handOver.owed(), text = streamed.trim()
    if (fact || teammate || loop.role && loop.role !== 'lead' || out || handedOff() || rewrites >= REWRITES || !text || readsIn(text, language)) return fact
    rewrites++
    rewriting = rewrote = true
    return JSON.stringify({ unfinished: { reason: `your reply is not written in ${language}, the language of this room, so it is not shown. Write all of it again in ${language}; it takes the place of what you wrote` } })
  }
  const step = (role: NonNullable<LoopOptions['role']>, notes: PromptContext, menu: AgentTool[], commands?: NativeTools, stop?: AbortSignal): Promise<AgentLoopResult> => {
    const ended = stop && signal ? AbortSignal.any([signal, stop]) : stop ?? signal
    const picked = shortlist()
    return runBot({ engine, workdir: engineCwd(paths), tools: menu.map(handOver).map(kept) }, message, {
      guided: false,
      history,
      ...loop,
      session: lane,
      ...(teammate ? { persona: teammate } : memory ? { memory } : {}),
      ...(picked ? { skills: picked } : {}),
      role,
      ...(role === 'build' ? { session: `${lane}:build` } : {}),
      ...(commands ? { native: commands } : {}),
      ...(ended ? { signal: ended } : {}),
      ...(steer ? { takeSteer: steer, ...(steered ? { steered } : {}) } : {}),
      owed,
      unhanded: wrote => { if (!rewriting) return handOver.unhanded(); rewrote = wrote; return !wrote },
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
        if (handedOff()) return
        if (out || (opened ? PAST_LINE.test(shown) : pastOpening(shown)) && !storing && !(opening && !opening.quiet) && !handOver.owes()) flow()
      },
      onSay: sayFirst,
      onReset: tool => {
        const text = (out ? streamed.slice(0, sent) : streamed).trim()
        const reads = readsIn(text, language), again = tool === undefined && (handOver.voided() || rewrote)
        if (text && !said && !reads && !out) unread = true
        if (out || text && reads && (!opened || replying) && !again) { opening = { text, quiet: false }; replying &&= out }
        const settles = !out && tool !== undefined && SETTLES_AT_ONCE.has(tool)
        if (opening && settles) opening.quiet = true
        if (opening && !settles && (out || tool !== undefined || !text)) openWith()
        said = text || said; streamed = ''; out = false; sent = 0; flowing = false; stuck = false; if (trace.first) firstDone = !again || first !== undefined; rewrote = false; onReset?.(tool)
      },
    })
  }
  try {
    memory = [memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, botId), message), loop.memory].filter(Boolean).join('\n\n') || undefined
    const jobs = await listTasks(paths)
    if (waits && !resultRow && jobs.some(job => job.botId === botId && job.state === 'running' && backgroundOpen(job))) { everyTool = everyTool.filter(tool => RUNNING_JOB_TOOLS.includes(tool.name)).map(tool => ({ ...tool, run: (args, ctx) => heard.length ? tool.run(args, ctx) : Promise.resolve(UNASKED_CHANGE) })); native = undefined }
    const bots = await loadBots(paths)
    const named = room || internal ? [] : mentions(message, mentionRoster(bots, botId)).map(id => bots.find(bot => bot.id === id)!.name.trim())
    const peers = internal || !everyTool.some(tool => tool.name === 'ask_peer') ? [] : mentions(message, peerRoster((await readFriends(paths)).friends, bots))
    const members = room && isGroupRoom(room.id) ? (await readRooms(paths)).find(one => one.id === room.id)?.members ?? [] : undefined
    if (members) everyTool = everyTool.filter(tool => tool.name !== 'ask_person')
    const roster = [await teamContext(paths, botId, jobs, true, members), named.length ? `Named with @ in this message: ${named.join(', ')}.` : '', peers.length ? `Friends' bots named with @ in this message, to ask with ask_peer: ${peers.join(', ')}.` : ''].filter(Boolean).join('\n')
    const handedOut = internal ? '' : jobFacts(jobs, room?.id ?? botId, new Date(), (task, part) => partStep(`${task}/${part}`))
    const me = bots.find(bot => bot.id === botId)
    const services = everyTool.some(tool => tool.name === 'use_connector') ? (await readConnectors(paths)).map(one => one.name) : []
    const desk = world.friends ?? world.machine?.friends
    const friends = desk && everyTool.some(tool => tool.name === 'ask_peer') ? friendsLine((await desk.list())['friends'] as FriendLine[]) : ''
    const notes: PromptContext = { ...context?.(), ...(me ? { self: selfOf(me) } : {}), roster: [roster, handedOut].filter(Boolean).join('\n\n'), ...(services.length ? { services } : {}), ...(friends ? { friends } : {}), calendar: calendarLine(), language }
    const chat = chatMenu(everyTool)
    const handed = new AbortController()
    const passing: AgentTool = { ...PASS_TOOL, effect: 'act', facts: true, run: async () => { nothingToAdd = true; handed.abort(); return 'Passed.' } }
    const making = chat.length < everyTool.length || native ? chat.filter(tool => tool.name === BUILD_TOOL.name) : []
    const lead = [...chat.filter(tool => tool.name !== BUILD_TOOL.name), ...making, ...pass ? [passing] : []]
    try {
      if (loop.role && loop.role !== 'lead') result = await step(loop.role, teammate ? { language } : notes, everyTool, native)
      else result = await step('lead', notes, lead, undefined, handed.signal)
    } catch (cause) {
      if (!nothingToAdd || signal?.aborted) throw cause
      streamed = ''
      firstDone = true
      result = { answer: '', steps: [], fellBack: false }
    }
    if (opening && !opening.quiet) openWith()
    await firstKept
    if (streamed.slice(sent).trim() && !handedOff()) letOut(streamed.slice(sent))
    await Promise.all(handing)
    const draft = handedOff() ? '' : result.answer.trim() ? result.answer : streamed.trim()
    result = { ...result, answer: scheduled && !draft ? '' : withMadeLinks(draft, result.steps.map(one => one.observation), message) }
    trace.final = { text: result.answer, ms: ms() }
  } catch (cause) {
    failure = cause
    trace.final = { text: streamed, ms: ms() }
    if (!signal?.aborted) trace.error = cause instanceof Error ? cause.message : String(cause)
  }
  if (!trace.first && trace.final.text.trim()) trace.first = { text: trace.final.text.trim().split('\n')[0]!, ms: trace.final.ms }
  else if (trace.first) trace.first.ms = seenAt ?? trace.final.ms
  if (signal?.aborted) trace.end = 'stop'
  if (scheduled && !trace.error && !trace.final.text.trim() && !result?.files?.length) {
    world.history.splice(0, world.history.length, ...world.history.filter(row => row !== asked && row !== firstRow))
    return { trace, ...(result ? { result } : { failure }) }
  }
  const apart = unread || opening ? undefined : firstApart(trace)
  if (firstRow && apart) firstRow.text = apart
  const choices = result?.asked ? result.options : undefined
  if (firstRow && !apart) world.history.splice(world.history.indexOf(firstRow), 1, replyRow(trace, resultRow, by, choices))
  else world.history.push(replyRow(trace, resultRow, by, choices))
  return { trace, ...(result ? { result } : { failure }), ...(first !== undefined ? { first } : {}), ...(handedOff() ? { delegated: true as const } : {}), ...(nothingToAdd ? { passed: true as const } : {}) }
}

type FriendLine = { name: string; owner: string; connected: boolean }
export const friendsLine = (friends: readonly FriendLine[]): string => friends.length ? `Friends' bots, asked with ask_peer: ${friends.map(one => `${one.name} (${one.owner}'s bot, ${one.connected ? 'reachable now' : 'away'})`).join(', ')}.` : ''

const greeting = new Set<string>()

export async function greet(world: Pick<World, 'paths' | 'engine' | 'courier'>, botId: string, keep: (row: World['history'][number]) => Promise<void>, person?: string): Promise<void> {
  if (greeting.has(botId)) return
  greeting.add(botId)
  try {
    const bot = (await loadBots(world.paths)).find(one => one.id === botId)
    if (!bot || (await readBotTranscript(world.paths, botId, 1)).length) return
    const own: World = { paths: world.paths, botId, engine: world.engine, ...(world.courier ? { courier: world.courier } : {}), history: [] }
    const { trace } = await answer(own, person ? `${GREETING} Their name is ${JSON.stringify(person)}.` : GREETING, { internal: true, tools: [] })
    const row = own.history.at(-1)
    if (!trace.error && row?.role === 'assistant' && row.text.trim() && !(await readBotTranscript(world.paths, botId, 1)).length) await keep(row)
  } finally { greeting.delete(botId) }
}
