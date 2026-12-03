import { join } from 'node:path'
import { addBotTask, calendarLine, createBot, engineCwd, ESCALATE_TOOL, initVault, isUntitledBotName, listTasks, loadBots, offerStudyTool, removeBotTask, runComet, teamContext, type AgentLoopResult, type AgentTool, type Bot, type Engine, type PromptContext, type VaultPaths, type WebCourier } from 'core'
import { beginFirstLine, endFirstLine, firstLineReady, firstLineSpoke, firstLineState } from './first-line.js'
import { taskRoot } from './file-work.js'
import { fetchPlainPage } from './plain-page.js'
import { addStudyOffer } from './study-offers.js'
import { toolKit } from './tool-kit.js'
import { threadKorean } from './usage-limit.js'
import type { teamRunner } from './team-runner.js'

type LoopOptions = NonNullable<Parameters<typeof runComet>[2]>
type AckInputs = Parameters<typeof beginFirstLine>[0]
type Turn = { role: string; text: string }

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
  takeSteer?(): string[]
  tools?: AgentTool[]
  imagePaths?: string[]
  ack?: Partial<Omit<AckInputs, 'message' | 'workdir' | 'signal'>>
  context?(): PromptContext
  skills?(): Promise<NonNullable<LoopOptions['skills']>>
  onToken?(text: string, held: boolean): void
  onReset?(drop?: boolean, tool?: string): void
  onStep?(line: string): void
}

export interface Answered { trace: AnswerTrace; result?: AgentLoopResult; failure?: unknown }

export interface Answering {
  run(options?: Omit<AnswerOptions, 'signal' | 'ack'>): Promise<Answered>
  end(): void
}

export const lastReplyOf = (history?: readonly Turn[]): string | undefined => [...(history ?? [])].reverse().find(one => one.role === 'assistant')?.text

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
  const base = [...kit.web, ...kit.files, ...kit.team, ...kit.learning, offerStudyTool({ offer: input => addStudyOffer(paths, botId, input, message) })]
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
  const { signal, ack, internal, ...rest } = options
  const answering = beginAnswer(world, message, { ...(signal ? { signal } : {}), ...(ack ? { ack } : {}), ...(internal ? { internal } : {}) })
  try { return await answering.run(rest) } finally { answering.end() }
}

export function beginAnswer(world: World, message: string, options: Pick<AnswerOptions, 'signal' | 'ack' | 'internal'> = {}): Answering {
  const { paths, botId } = world
  const engine = world.team?.leadEngine(`bot-${botId}`, world.engine) ?? world.engine
  const { signal, ack: asked = {}, internal } = options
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
  const quick = beginFirstLine({
    interactive: true, studying: false, limited: false, secret: false, engine: async () => engine,
    ...asked,
    channel, message, korean, workdir: engineCwd(paths), signal: turn,
    show: line => { shownFirst(); trace.first ??= { text: line, ms: ms() }; asked.show?.(line) },
  })
  firstLineReady(channel)
  const run = async (options: Omit<AnswerOptions, 'signal' | 'ack'> = {}): Promise<Answered> => {
    const { takeSteer, tools, imagePaths, context, onToken, onReset, onStep, skills, native, ...loop } = options
    let streamed = '', said = '', spoke = false, firstLine = false, result: AgentLoopResult | undefined, failure: unknown
    const heard: string[] = []
    const steer = takeSteer && ((): string[] => { const words = takeSteer(); heard.push(...words); return words })
    const everyTool = tools ?? worldTools(world, message, signal)
    let shortlist: LoopOptions['skills']
    const lead = (role: 'work' | 'deep', notes: PromptContext, menu: AgentTool[], stop?: AbortSignal): Promise<AgentLoopResult> => {
      const ended = stop && signal ? AbortSignal.any([signal, stop]) : stop ?? signal
      return runComet({ engine, workdir: engineCwd(paths), tools: menu, ...(imagePaths ? { imagePaths } : {}) }, message, {
        guided: false,
        session: botId,
        history,
        ...loop,
        ...(shortlist ? { skills: shortlist } : {}),
        role,
        ...(role === 'deep' ? { session: `${loop.session ?? botId}:deep` } : {}),
        ...(native ? { native } : {}),
        ...(ended ? { signal: ended } : {}),
        ...(steer ? { takeSteer: steer } : {}),
        context: notes,
        onStep: line => { trace.steps.push({ line, ms: ms() }); onStep?.(line) },
        onToken: text => {
          const now = firstLineState(channel), hold = !!now && 'pending' in now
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
        onReset: (drop, tool) => { said = streamed.trim() || said; streamed = ''; onReset?.(drop, tool) },
      })
    }
    try {
      const decided = await quick
      if (decided) trace.brief = decided.brief
      shortlist = skills ? await skills() : undefined
      const up = firstLineState(channel)
      const roster = await teamContext(paths, botId, await listTasks(paths))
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
    if (firstRow && !apart) world.history.splice(world.history.indexOf(firstRow), 1, replyRow(trace, internal))
    else world.history.push(replyRow(trace, internal))
    return { trace, ...(result ? { result } : { failure }) }
  }
  return { run, end: () => endFirstLine(channel) }
}
