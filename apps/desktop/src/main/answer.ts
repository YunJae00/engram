import { join } from 'node:path'
import { addBotTask, backgroundOpen, calendarLine, createBot, engineCwd, ESCALATE_TOOL, initVault, isUntitledBotName, listTasks, loadBots, removeBotTask, runBot, RUNNING_JOB_TOOLS, teamContext, type AgentLoopResult, type AgentTool, type Bot, type Engine, type PromptContext, type VaultPaths, type WebCourier } from 'core'
import { beginFirstLine, endFirstLine, firstLineReady, firstLineSpoke, firstLineState } from './first-line.js'
import { taskRoot } from './file-work.js'
import { fetchPlainPage } from './plain-page.js'
import { toolKit } from './tool-kit.js'
import { threadKorean } from './usage-limit.js'
import type { teamRunner } from './team-runner.js'

type LoopOptions = NonNullable<Parameters<typeof runBot>[2]>
type AckInputs = Parameters<typeof beginFirstLine>[0]

function selfOf(bot: Bot): NonNullable<PromptContext['self']> {
  const name = isUntitledBotName(bot.name.trim()) ? '' : bot.name.trim(), role = bot.primary ? '' : bot.label?.trim(), brief = bot.purpose.trim()
  return { ...(name ? { name } : {}), ...(name && role ? { role } : {}), ...(brief ? { brief } : {}) }
}

export interface World {
  paths: VaultPaths
  botId: string
  engine: Engine
  courier?: WebCourier
  history: (NonNullable<LoopOptions['history']>[number] & { progress?: boolean; error?: string; result?: boolean })[]
  team?: ReturnType<typeof teamRunner>
}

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
  const bot = await createBot(paths, { name: 'Engram' })
  return { paths, botId: bot.id, engine, courier, history: [] }
}

export function worldTools(world: World, message: string, signal?: AbortSignal): AgentTool[] {
  const { paths, botId } = world
  const kit = toolKit({
    paths,
    channel: `bot-${botId}`,
    courier: world.courier ?? plainCourier,
    retrieve: async () => [],
    log: () => {},
    bot: {
      schedule: {
        list: async () => (await loadBots(paths)).flatMap(bot => bot.tasks ?? []),
        add: input => addBotTask(paths, botId, input),
        remove: async id => { const had = (await loadBots(paths)).some(bot => bot.tasks?.some(task => task.id === id)); await removeBotTask(paths, botId, id); return had },
      },
      changed: () => {},
      said: () => message,
    },
    files: { readable: [], workFolder: join(taskRoot(paths), `bot-${botId}`), consent: {}, host: { app: { getPath: () => paths.workspace }, assertDesktopTurnNotStopped: () => signal?.throwIfAborted() } },
  })
  const base = [...kit.web, ...kit.files, ...kit.team, ...kit.learning]
  const team = world.team?.tools(`bot-${botId}`, {
    engine: world.engine,
    workdir: engineCwd(paths),
    guided: false,
    said: () => message,
    nativeFor: async () => undefined,
    toolsFor: async () => base,
  }, () => {}) ?? []
  return [...base, ...team]
}

const firstApart = (trace: AnswerTrace): string | undefined => trace.first && !trace.final.text.trim().startsWith(trace.first.text.trim()) ? trace.first.text : undefined
const replyRow = (trace: AnswerTrace, result?: boolean): World['history'][number] => ({ role: 'assistant', text: trace.final.text, ...(trace.error ? { error: trace.error } : {}), ...(result ? { result } : {}) })

export async function answer(world: World, message: string, options: AnswerOptions = {}): Promise<Answered> {
  const { signal, ack, internal, waits, result, ...rest } = options
  const answering = beginAnswer(world, message, { ...(signal ? { signal } : {}), ...(ack ? { ack } : {}), ...(internal ? { internal } : {}), ...(waits ? { waits } : {}), ...(result ? { result } : {}) })
  try { return await answering.run(rest) } finally { answering.end() }
}

export function beginAnswer(world: World, message: string, options: Pick<AnswerOptions, 'signal' | 'ack' | 'internal' | 'waits' | 'result'> = {}): Answering {
  const { paths, botId } = world
  const engine = world.team?.leadEngine(`bot-${botId}`, world.engine) ?? world.engine
  const { signal, ack: asked = {}, internal, waits, result: resultRow } = options
  const history = world.history.filter(one => !one.progress && !one.error)
  if (!internal) world.history.push({ role: 'user', text: message })
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  const trace: AnswerTrace = { message, steps: [], final: { text: '', ms: 0 }, end: 'done' }
  const channel = asked.channel ?? `bot-${botId}`
  const korean = asked.korean ?? threadKorean(message, world.history)
  const turn = signal ?? new AbortController().signal
  let firstRow: World['history'][number] | undefined
  const shownFirst = () => { if (!trace.first) world.history.push(firstRow = { role: 'assistant', text: '', progress: true }) }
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
    let everyTool = tools ?? worldTools(world, message, signal), native = offered
    let shortlist: LoopOptions['skills']
    const lead = (role: 'work' | 'deep', notes: PromptContext, menu: AgentTool[], stop?: AbortSignal): Promise<AgentLoopResult> => {
      const ended = stop && signal ? AbortSignal.any([signal, stop]) : stop ?? signal
      return runBot({ engine, workdir: engineCwd(paths), tools: menu }, message, {
        guided: false,
        session: botId,
        history,
        ...loop,
        ...(shortlist ? { skills: shortlist } : {}),
        role,
        ...(role === 'deep' ? { session: `${loop.session ?? botId}:deep` } : {}),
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
      const up = firstLineState(channel)
      const jobs = await listTasks(paths)
      if (waits && jobs.some(job => job.botId === botId && job.state === 'running' && backgroundOpen(job))) { everyTool = everyTool.filter(tool => RUNNING_JOB_TOOLS.includes(tool.name)); native = undefined }
      const roster = await teamContext(paths, botId, jobs)
      const me = (await loadBots(paths)).find(bot => bot.id === botId)
      const notes: PromptContext = { ...context?.(), ...(me ? { self: selfOf(me) } : {}), ...(roster ? { roster } : {}), calendar: calendarLine(), ...(up ? { firstLine: up } : {}) }
      const handed = new AbortController()
      const escalate: AgentTool = { ...ESCALATE_TOOL, run: async args => { trace.escalated = { why: String(args['why'] ?? ''), said: streamed.trim() || said, ms: ms() }; handed.abort(); return 'Passed on.' } }
      try { result = loop.role === 'deep' ? await lead('deep', notes, everyTool) : await lead('work', notes, [...everyTool, escalate], handed.signal) }
      catch (cause) {
        const passed = trace.escalated
        if (!passed || signal?.aborted) throw cause
        streamed = ''
        result = await lead('deep', { ...notes, ...(passed.said ? { firstLine: { shown: passed.said } } : {}), escalated: { why: passed.why, heard } }, everyTool)
      }
      result = result.answer.trim() ? result : { ...result, answer: streamed.trim() }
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
    if (firstRow && !apart) world.history.splice(world.history.indexOf(firstRow), 1, replyRow(trace, resultRow))
    else world.history.push(replyRow(trace, resultRow))
    return { trace, ...(result ? { result } : { failure }) }
  }
  return { run, end: () => endFirstLine(channel) }
}
