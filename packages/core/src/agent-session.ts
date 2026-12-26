import { outputCards, finalDesktopFailure } from './agent-session-result.js'
import { collectionProgress } from './collection-progress.js'
import type { EmitterRow, ToolSessionJob, ToolSessionResult } from './engine/types.js'
import type { AgentLoopDeps, AgentLoopOptions, AgentLoopResult, AgentLoopStep } from './agent-loop.js'
import { withinBudget, toolBudgetMs, ToolOverBudget } from './tool-budget.js'
import { sessionMenu } from './session-menu.js'
import { runAgentLoop, said, toldOf } from './agent-loop.js'
import { SAYS, saidFirst } from './team-tools.js'
import { parseAsk } from './ask.js'
import { readGate } from './read-gate.js'
import { classifyEngineError, DESKTOP_TOOL_ISOLATION_MESSAGE, EngineCallError, NATIVE_OUTPUT_BYTES, type ToolSessionCall } from './engine/types.js'
import { MODEL_TIER, promptFor, sessionFlags } from './prompt.js'
import { withoutSecrets } from './secrets.js'
import { desktopScopeTools, desktopStepArgs, desktopStepSummary, isDesktopTool } from './desktop-tools.js'
import { taskPlan } from './agent-plan.js'
import { officeWriteUnverified } from './office-verification.js'
import { officeArithmeticFault } from './office-arithmetic.js'
import { evidenceFault } from './work-evidence.js'
import { pageDelta } from './page-delta.js'
import { pacedTools } from './engine/pace.js'
import { TASK_TOKEN_BUDGET } from './delegated-tasks.js'
import { ANSWER_FROM_THIS, LEAD_ALWAYS } from './team-hire-tools.js'
import { closedCut, delivered } from './outside.js'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { WALL_UNREAD } from './bot-page-tools.js'


export const SESSION_MAX_CALLS = 120
const CALL_CEILING = 300
const REPEAT_GUARDED = new Set(['press', 'type_text', 'choose', 'press_point', 'page_steps', 'hover', 'reveal'])
const RECEIPT_ACTIONS = new Set(['press', 'press_point', 'press_key', 'type_text', 'choose', 'page_steps', 'page_each', 'upload_file'])
const PAGE_MOVES = new Set([...REPEAT_GUARDED, 'press_key', 'scroll', 'open_page', 'search_web', 'read_pages'])
const CONTENT_TOOLS = new Set(['read_pages', 'file_read', 'file_read_package', 'file_read_workbook', 'read_live_document', 'edit_live_document', 'compose_live_document', 'search_memory', 'read_note', 'open_page', 'read_open_page', 'search_web', 'press', 'type_text', 'choose', 'page_steps', 'scroll', 'hover', 'press_key', 'press_point', 'reveal', 'look', 'page_each'])

function readSoFar(steps: AgentLoopStep[], history?: AgentLoopOptions['history']): string {
  return [...said(history), ...steps.filter((step) => CONTENT_TOOLS.has(step.tool)).map((step) => step.observation)].join('\n')
}

function summarizeArgs(args: Record<string, unknown>): string {
  const first = Object.values(args).find((value) => typeof value === 'string' && value.trim())
  return typeof first === 'string' ? first.slice(0, 80) : ''
}

export function withSteer(text: string, said: string[]): string {
  if (!said.length) return text
  return `${text ? `${text}\n\n` : ''}${STEER_HEAD}${said.map(line => JSON.stringify(line)).join(', then ')}${STEER_TAIL}`
}

export const STEP_IDLE_MS = 25_000
export const TURN_SETTLE_MS = 600
export function endsClean(commands: Promise<boolean> | boolean, report: (done: () => void) => void): Promise<boolean> {
  const clean = Promise.resolve(commands).catch(() => false)
  const reported = new Promise<boolean>(done => { report(() => done(true)); void clean.then(() => setTimeout(() => done(false), TURN_SETTLE_MS)) })
  return Promise.all([clean, reported]).then(([ended, said]) => ended && said)
}
export const RETRY_STEP = 'Your last step got no reply in time and was cut. Carry on from where you were; the calls already made have their results above, so do not make them again.'
export const COMMANDS_ALLOWED = 'The person allowed commands here. Continue the task, running the command you were about to run.'
export const stalledEnd = (answer: string): ToolSessionResult => answer ? { answer } : { answer, error: 'the step got no reply in time' }

export const ANSWER_NOW = 'Call no more search or reading tools. Finish now from what you have: what you found with its addresses, and in one plain clause what is not out yet.'

export const HAND_OVER_NOW = 'That call was not run: the time for work inside this reply is used up. Hand the rest over now with assign or build, or answer from what you have and say in one plain clause what is not out yet.'

const CLOSE_GRACE_MS = 150
const CLOSE_TAIL_MS = 15_000
const LATE_STEER_ROUNDS = 3
const OWED_ROUNDS = 3
const UNSAID_NOTE = 'The person has not seen what you wrote before your last step. Call no more tools and write your answer now.'
const STILL_RUNNING = 'That call is still running; its result will be given to you when it is ready, so do not call it again.'
const LANDED_HEAD = ' call that was still running has finished:\n'
const landedResult = (name: string, text: string): string => `The ${name}${LANDED_HEAD}${text}`
const NOT_RUN = 'That call was not run.'
const OUT_OF_CALLS = 'No more calls. Say what is done and what is not, and claim nothing unfinished as done.'
const BUDGET_WARNING = 'Little is left of this job\'s budget. Stop exploring, finish with what you have, and say what is not verified.'
const STEER_HEAD = 'The person just wrote, while you work: '
const STEER_TAIL = '. Answer them in one short line, then go on with it taken into account; if it changes or stops the job, do that.'
const CUT_SHOWN = 'Cut at their message: what is shown stays; nothing after it was said or run. After your one line, carry on with their words taken in: do what is undone, then write the whole result once.'
const CUT_HELD = '(Cut by the clock: this is what had arrived.)'
const CUT_EMPTY = 'Cut by the clock before anything arrived.'
const CUT_GRACE_MS = 300
const CUT_COMMAND = 'The command that was running was stopped at their message and may have run partly. Check what it left before running anything again.'
const NATIVE_PARTIAL = 'that did not work: Native action did not report success; it may have partly happened. Inspect the current state and do not repeat it.'
export const LENGTH_LINE = '(Cut here for length. Read a narrower part for the rest.)'
export const PICTURE_LINE = '(The picture was not attached: too large or too many at once.)'
export const REPORT_WAIT_MS = 2_000
export const RESPONSE_CALLS = 19
export const STOPPED_CALLS = 10
export const EXTRA_BYTES = 12_000
export const RESULT_BYTES = 36_000
export const READ_BYTES = 8_000
export const STEP_BYTES = 72_000
export const PICTURE_COUNT = 6_000
const PICTURE_CHARS = 1_400_000
const PICTURE_FILE_BYTES = 1_050_000
const STEP_PICTURES = 4
const LANDED_CHARS = 6_000
const WAITING_CHARGE = 303
const MESSAGE_NOTES = 1_000
export const LINES = { lead: { stop: 120_000, ceiling: 180_000, vendor: { on: 36_400, off: 26_700 } }, reading: { stop: 40_000, ceiling: 90_000, vendor: { on: 10_600, off: 10_600 } } } as const
const NATIVE_MARGIN = 48_000
const PAGED = /\.(pdf|docx?|pptx?|xlsx?|key|pages|numbers)$/i
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|tiff?|heic)$/i
export const EMITTERS: readonly { row: EmitterRow; texts: readonly string[]; charge: 'class' | 'bytes' | 'message' | 'start' }[] = [
  { row: 'waiting', texts: [STILL_RUNNING, LANDED_HEAD, OUT_OF_CALLS, ANSWER_NOW], charge: 'class' },
  { row: 'refusal', texts: [OUT_OF_CALLS, ANSWER_NOW, HAND_OVER_NOW, ANSWER_FROM_THIS], charge: 'bytes' },
  { row: 'message', texts: [STEER_HEAD, STEER_TAIL, STILL_RUNNING, NOT_RUN, CUT_SHOWN, CUT_COMMAND], charge: 'message' },
  { row: 'landed', texts: [LANDED_HEAD], charge: 'bytes' },
  { row: 'step', texts: [RETRY_STEP, COMMANDS_ALLOWED], charge: 'bytes' },
  { row: 'once', texts: [BUDGET_WARNING], charge: 'start' },
  { row: 'tool', texts: [LENGTH_LINE, PICTURE_LINE, WALL_UNREAD, 'The question is already with the person. Reply with that question and nothing else.', 'A card is already with the person. End your answer now, in one line.', 'The turn already ended with your last reply to the person. Call nothing more.', 'The question is with the person. Reply with exactly that question and nothing else.', 'that tool is not available this turn', 'The call was canceled.', CUT_HELD, CUT_EMPTY, 'This turn has no commands.', 'The permission check failed.'], charge: 'bytes' },
]
const spent = new Set<string>()
const byteSize = (text: string): number => Buffer.byteLength(text)
function cutBytes(text: string, room: number): string {
  if (byteSize(text) <= room) return text
  const kept = Buffer.from(text).subarray(0, Math.max(0, room)).toString().replace(/\uFFFD+$/, '')
  const end = kept.lastIndexOf('\n')
  return end > kept.length / 2 ? kept.slice(0, end) : kept
}

export async function runToolSession(deps: AgentLoopDeps, task: string, options: AgentLoopOptions = {}): Promise<AgentLoopResult> {
  const desktop = deps.tools.some((tool) => isDesktopTool(tool.name))
  const files = deps.tools.some((tool) => tool.name.startsWith('file_'))
  const workflow = desktop || files
  const browser = !options.lookup && deps.tools.some(tool => tool.name === 'open_page')
  const planned = workflow || browser
  const kind = options.lookup ? 'lookup' as const : 'work' as const
  const baseCalls = browser ? 120 : SESSION_MAX_CALLS
  if (workflow && deps.engine.desktopToolIsolation !== true) throw new Error(DESKTOP_TOOL_ISOLATION_MESSAGE)
  deps = { ...deps, tools: sessionMenu(desktopScopeTools(deps.tools)) }
  const engine = deps.engine
  if (!engine.runTools) throw new Error('this brain has no tool session')
  const runTools = pacedTools(engine.id, engine.runTools.bind(engine))
  const steps: AgentLoopStep[] = []
  let cutCall: ((text: string) => Promise<boolean>) | null = null
  let shown = false, spoke = false, hosts = 0, writing = 0, wordsWait = false, saying = false
  const unread: string[] = []
  const line = options.lookup ? LINES.reading : LINES.lead
  const part = options.role === 'teammate' || options.role === 'build'
  const steered = options.steered
  const steerText = part ? (text: string, said: string[]): string => [text, ...said].filter(Boolean).join('\n\n') : withSteer
  let callText = ''
  type Response = { calls: number; waiting: boolean; started: boolean; applied: number; own?: number; ownAt: number; late: boolean; from: number; bytes: number; pictures: number; timer?: ReturnType<typeof setTimeout>; wakes: (() => void)[]; turned: Set<() => void> }
  const responses: Response[] = []
  const reports: { response: Response; tokens: number }[] = []
  const heldMessages: string[] = []
  const decidedNatives: string[] = []
  let anchor = { value: 0, from: 0 }, crossed = 0, gateStopped = false, refusals = 0, extra = 0, maxCallInput = 0, gateClosed = false
  let reopen: () => void = () => {}
  const reopened = new Promise<ToolSessionResult>(go => { reopen = () => go({ answer: '' }) })
  let sequence: Promise<void> = Promise.resolve()
  const estimate = (): number => anchor.value + crossed - anchor.from
  const openResponse = (started: boolean, applied = 0): Response => { const response: Response = { calls: 0, waiting: false, started, applied, ownAt: 0, late: false, from: crossed, bytes: 0, pictures: 0, wakes: [], turned: new Set() }; responses.push(response); return response }
  const current = (): Response => responses.at(-1) ?? openResponse(true)
  const inSequence = (step: () => Promise<void> | void): Promise<void> => { sequence = sequence.then(step).catch(() => undefined); return sequence }
  const wake = (response: Response): void => { clearTimeout(response.timer); for (const go of response.wakes.splice(0)) go() }
  const closeGate = (): void => {
    if (gateClosed) return
    gateClosed = true
    for (const response of responses) wake(response)
    reopen()
  }
  const give = (row: EmitterRow, text: string, prepaid = false): string | undefined => {
    const rule = EMITTERS.find(one => one.row === row)!.charge
    const charge = prepaid || rule === 'start' ? 0 : rule === 'class' ? WAITING_CHARGE : rule === 'message' ? byteSize(text) + MESSAGE_NOTES : byteSize(text)
    if (gateClosed) return undefined
    if (extra + charge > EXTRA_BYTES) { closeGate(); return undefined }
    extra += charge
    options.onMetric?.({ kind: 'host', operation: 'give', counts: { [row]: charge, extra } })
    return text
  }
  const refuse = (): boolean => {
    gateStopped = true
    if (++refusals > STOPPED_CALLS) { closeGate(); return false }
    return true
  }
  const settle = (response: Response, at: number): Promise<void> => {
    const deadline = at + REPORT_WAIT_MS
    if (!response.late && response.own !== undefined && response.ownAt >= deadline) { response.own = undefined; response.late = true }
    if (response.late || response.own !== undefined || gateClosed) return Promise.resolve()
    if (Date.now() >= deadline) { response.late = true; return Promise.resolve() }
    return new Promise(go => {
      response.wakes.push(go)
      if (response.timer) return
      options.onMetric?.({ kind: 'host', operation: 'report-wait', counts: { response: responses.indexOf(response), until: deadline } })
      response.timer = setTimeout(() => { response.late = true; wake(response) }, deadline - Date.now())
    })
  }
  const pay = (said: string[]): string[] => {
    const paid: string[] = []
    for (const [index, words] of said.entries()) {
      if (give('message', words) === undefined) { heldMessages.push(...said.slice(index)); break }
      paid.push(words)
    }
    return paid
  }
  const takeSteer = (): string[] => [...unread.splice(0), ...pay(options.takeSteer?.() ?? [])]
  type Outcome = Awaited<ReturnType<ToolSessionCall['run']>>
  const textOf = (outcome: Outcome): string => typeof outcome === 'string' ? outcome : outcome.text
  const sized = (response: Response, outcome: Outcome): number => Math.min(byteSize(textOf(outcome)), RESULT_BYTES, STEP_BYTES - response.bytes) + (typeof outcome !== 'string' && outcome.image ? PICTURE_COUNT : 0)
  const cross = (response: Response, outcome: Outcome, room: number): { outcome: Outcome; cut: boolean } => {
    const text = textOf(outcome), limit = Math.max(0, Math.min(RESULT_BYTES, STEP_BYTES - response.bytes, room))
    let image = typeof outcome === 'string' ? undefined : outcome.image, tail = ''
    if (image && (image.data.length > PICTURE_CHARS || response.pictures >= STEP_PICTURES || byteSize(text) + PICTURE_COUNT > limit)) { image = undefined; tail = `\n${give('tool', PICTURE_LINE) ?? ''}` }
    const kept = closedCut(text, limit - (image ? PICTURE_COUNT : 0), cutBytes), cut = kept !== text
    if (cut) tail = `\n${give('tool', LENGTH_LINE) ?? ''}${tail}`
    response.bytes += byteSize(kept)
    crossed += byteSize(kept) + (image ? PICTURE_COUNT : 0)
    if (image) response.pictures++
    const shown = tail.trim() ? `${kept}${tail}` : kept
    return { outcome: image ? { text: shown, image } : shown, cut }
  }
  const nativeCost = (name: string, input: Record<string, unknown>): number | string | undefined => {
    const response = current(), file = name === 'Read' && typeof input['file_path'] === 'string' ? input['file_path'] : ''
    if (gateClosed) return undefined
    const picture = PICTURE.test(file)
    if (PAGED.test(file) || picture && (response.pictures >= STEP_PICTURES || (() => { try { return statSync(resolve(options.native!.cwd, file)).size > PICTURE_FILE_BYTES } catch { return false } })())) return give('tool', PICTURE_LINE)
    const cost = picture ? PICTURE_COUNT : NATIVE_OUTPUT_BYTES
    if (response.waiting || gateStopped || estimate() + cost > line.stop) return refuse() ? give('refusal', OUT_OF_CALLS) : undefined
    return cost
  }
  const countNative = (name: string, input: Record<string, unknown>, cost: number): void => {
    crossed += cost
    if (name === 'Read' && PICTURE.test(String(input['file_path'] ?? ''))) current().pictures++
    if (estimate() > line.stop + NATIVE_MARGIN) closeGate()
  }
  const nudges = new Set<() => void>()
  const ready = (): void => { const go = [...nudges]; nudges.clear(); for (const one of go) one() }
  const callWritten = (): void => { writing = Math.max(0, writing - 1); if (!writing) ready() }
  const cuttable = (): boolean => !!cutCall && hosts === 0 && writing === 0
  const finished: string[] = []
  const detached = new Set<Promise<void>>()
  const compactPage = pageDelta()
  const plan = taskPlan(steps, options.plan, options.onPlan)
  const collection = collectionProgress(steps)
  const tools = [...deps.tools, ...(browser && !deps.tools.some(tool => tool.name === 'hand_back') ? [collection.tool] : []), ...(planned && deps.tools.some(tool => isDesktopTool(tool.name) && tool.acts !== false) ? [plan.tool] : [])]
  const allowance = () => Math.min(options.maxCalls ?? 120, 120, baseCalls + plan.completed() * 20)
  const started = Date.now()
  let working = started
  const lifetime = new AbortController()
  const runEnd = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal
  let tokensUsed = 0, budgetExhausted = false
  let budgetWarning: string | undefined
  let budgetWarned = false
  const tokenBudget = options.tokenBudget ?? TASK_TOKEN_BUDGET
  const budgetNote = `The task token budget (${tokenBudget.toLocaleString('en-US')} new tokens available for this turn) was reached.`
  let startedCalls = 0
  let queued = 0
  const running = new Set<{ name: string; at: number; native: boolean; step?: AgentLoopStep }>()
  let unfinishedCalls = false
  let deciding = 0
  const waitingForPerson = () => deciding > 0 || options.waitingForPerson?.() === true
  const inTurn = readGate()
  let reserved = 0
  const together = new Set(deps.tools.filter(tool => tool.parallel).map(tool => tool.name))
  let asked: { question: string; options: string[] } | null = null
  let exhausted = false, finishTold = false
  const cutShort = (tool: { finishes?: boolean }): boolean => !tool.finishes && options.finishNow?.aborted === true
  const finishLine = (): string => { finishTold = true; exhausted = true; return give('refusal', deps.tools.some(tool => tool.finishes) ? ANSWER_FROM_THIS : ANSWER_NOW) ?? '' }
  let extended = false
  let toolMs = 0
  let renewed = false
  const leads = !options.lookup && (options.role ?? 'lead') === 'lead'
  const renew = (): void => { if (leads) working = Date.now(); if (!options.lookup || renewed) return; renewed = true; exhausted = false; extended = false; startedCalls = 0; working = Date.now() }
  let stalled = false, stallNote = ''
  let closed: string | undefined, composing = false, close: ((result: ToolSessionResult) => void) | undefined
  const closeLines: string[] = []
  let held: (() => void)[] | undefined
  const release = (): void => { const kept = held; held = undefined; for (const show of kept ?? []) show() }
  const calls: ToolSessionCall[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    argsSchema: tool.argsSchema,
    ...(tool.parallel ? { parallel: true as const } : {}),
    run: async (args) => {
      signal.throwIfAborted()
      if (asked) return give('tool', 'The question is already with the person. Reply with that question and nothing else.') ?? ''
      if (closed !== undefined) return give('tool', 'The turn already ended with your last reply to the person. Call nothing more.') ?? ''
      if (cutShort(tool)) return finishLine()
      const closing = typeof tool.closes === 'function' ? tool.closes(args) : tool.closes === true
      if (!closing) { composing = true; release() }
      const late = !tool.finishes && options.deadlineMs !== undefined && startedCalls > 0 && Date.now() - working > options.deadlineMs && !(leads && LEAD_ALWAYS.has(tool.name))
      if (late && leads || options.lookup && !renewed && !tool.finishes && (late || startedCalls + 1 > allowance())) {
        const waiting = takeSteer()
        if (waiting.length) { renew(); return steerText(NOT_RUN, waiting) }
      }
      if (late && leads) return give('refusal', HAND_OVER_NOW) ?? ''
      if (late) {
        exhausted = true
        return give('refusal', ANSWER_NOW) ?? ''
      }
      const budget = allowance()
      const cost = tool.finishes ? 0 : tool.name === 'read_pages' && Array.isArray(args['pages']) ? Math.min(4, Math.max(1, args['pages'].length)) : 1
      const checkpoint = !exhausted && tool.name === 'task_plan' && startedCalls === budget && budget < Math.min(options.maxCalls ?? 120, 120)
        && Object.keys(args).length === 2 && typeof args['finding'] === 'string' && args['evidenceStep'] === steps.length
      const finding = browser && budget >= baseCalls && startedCalls + cost <= (options.maxCalls ?? CALL_CEILING)
      if (startedCalls + cost > budget && finding) extended = true
      if (startedCalls + cost > budget && !checkpoint && !finding) {
        exhausted = true
        return give('refusal', options.lookup ? ANSWER_NOW : OUT_OF_CALLS) ?? ''
      }
      if (PAGE_MOVES.has(tool.name) || RECEIPT_ACTIONS.has(tool.name)) collection.invalidate()
      startedCalls += cost
      options.onStep?.(`${tool.name}: ${desktopStepSummary(tool.name, args) ?? summarizeArgs(args)}`)
      let observation: string
      let modelObservation: string | undefined
      let image: { data: string; mimeType: string } | undefined
      let observedAfterAction = false, committed = false
      let committedStep: AgentLoopStep | undefined
      const toolStarted = performance.now()
      try {
        const clock = tool.finishes ? undefined : options.finishNow
        const reading = <T>(work: (own: AbortSignal) => Promise<T>): Promise<T> => withinBudget(tool.name, signal, own => !clock ? work(own) : new Promise<T>((done, fail) => {
          let grace: ReturnType<typeof setTimeout> | undefined
          const late = (): void => { grace = setTimeout(() => fail(new Error(CUT_EMPTY)), CUT_GRACE_MS) }
          clock.addEventListener('abort', late, { once: true })
          void work(AbortSignal.any([own, clock])).then(done, fail).finally(() => { clearTimeout(grace); clock.removeEventListener('abort', late) })
        }), waitingForPerson)
        const context = { task, steps: steps.slice(), read: readSoFar(steps, options.history), signal, wrote: callText, onCommitted: () => {
          committed = true
          if (!committedStep) {
            committedStep = { tool: tool.name, args: desktopStepArgs(tool.name, args), observation: 'that did not work: Dispatched; completion is unconfirmed. Do not repeat this action.', committed: true }
            steps.push(committedStep)
          }
        } }
        if (tool.runRich) {
          const outcome = await reading(own => tool.runRich!(args, { ...context, signal: own }))
          observation = outcome.text
          image = outcome.image
          modelObservation = compactPage(options.compactObservations === false || kind !== 'work' ? undefined : outcome.page)
          observedAfterAction = outcome.observedAfterAction === true
          committed ||= outcome.committed === true
        } else observation = await reading(own => tool.run(args, { ...context, signal: own }))
      } catch (err) {
        if (signal.aborted) throw err
        if (cutShort(tool)) return [give('tool', CUT_EMPTY), finishLine()].filter(Boolean).join('\n\n')
        observation = `that did not work: ${err instanceof Error ? err.message : String(err)}`
      }
      if (!modelObservation) compactPage()
      const duration = performance.now() - toolStarted
      toolMs += duration
      options.onMetric?.({ kind: 'tool', operation: tool.name, ms: Math.round(duration) })
      options.onMetric?.({ kind: 'observation', fullChars: observation.length, sentChars: (modelObservation ?? observation).length })
      signal.throwIfAborted()
      await options.onObservation?.(tool.name, observation, committed ? desktopStepArgs(tool.name, args) : undefined)
      const completedStep = { tool: tool.name, args: desktopStepArgs(tool.name, args), observation, ...toldOf(tool, observation), ...(observedAfterAction ? { observedAfterAction: true } : {}), ...(committed ? { committed: true } : {}) }
      if (committedStep) Object.assign(committedStep, completedStep)
      else steps.push(completedStep)
      const ask = parseAsk(observation)
      if (ask) {
        asked = ask
        return give('tool', 'The question is with the person. Reply with exactly that question and nothing else.') ?? ''
      }
      const warning = budgetWarning
      budgetWarning = undefined
      const notes = [
        ...(warning ? [warning] : []),
        ...(collection.pending() ? [collection.pending()!] : []),
        ...(planned ? [`Observation step ${steps.length}`, ...(plan.pending() ? [plan.pending()!] : [])] : []),
      ]
      const shown = delivered(tool, modelObservation ?? completedStep.told ?? observation)
      const result = notes.length ? `${shown}\n(${notes.join('; ')})` : shown
      const said = takeSteer()
      if (said.length) renew()
      if (closing && !composing && !said.length && !observation.startsWith('that did not work')) {
        closeLines.push(observation)
        held ??= []
        const mark = startedCalls
        setTimeout(() => { if (startedCalls === mark && queued === 0 && !composing && !asked && !signal.aborted) { closed = closeLines.join('\n'); close?.({ answer: closed }) } }, CLOSE_GRACE_MS)
      } else release()
      const text = steerText(cutShort(tool) ? [result, give('tool', CUT_HELD), '', finishLine()].join('\n') : result, said)
      return image ? { text, image } : text
    },
  }))
  const heard = new AbortController()
  const listening = AbortSignal.any([signal, heard.signal])
  const heardWhile = async (settled: Promise<unknown>): Promise<string[] | undefined> => {
    if (!steered) return undefined
    let over = false
    const done = new AbortController()
    void settled.then(() => { over = true; done.abort() }, () => { over = true; done.abort() })
    while (!over && !listening.aborted) {
      await Promise.race([steered(AbortSignal.any([listening, done.signal])), settled.catch(() => undefined)])
      if (over || listening.aborted) return undefined
      const said = takeSteer()
      if (said.length) { done.abort(); return said }
    }
    return undefined
  }
  const withFinished = (outcome: Outcome): Outcome => {
    if (!finished.length) return outcome
    const back = finished.splice(0).join('\n\n')
    return typeof outcome === 'string' ? `${outcome}\n\n${back}` : { ...outcome, text: `${outcome.text}\n\n${back}` }
  }
  const land = (text: string): void => { finished.push(text) }
  const runCall = async (call: ToolSessionCall, args: Record<string, unknown>): Promise<Outcome> => {
    queued++
    let open = true
    const shut = (): void => { if (!open) return; open = false; queued = Math.max(0, queued - 1); if (!queued) ready() }
    const run = async () => {
      signal.throwIfAborted()
      const active = { name: call.name, at: Date.now(), native: false }
      running.add(active)
      try { return await call.run(args) } finally { running.delete(active) }
    }
    const outcome = inTurn(together.has(call.name), run)
    const settled = outcome.finally(shut)
    const own = wordsWait
    wordsWait = false
    const said = own ? undefined : await heardWhile(settled)
    if (!said) return await settled
    shut()
    const back = settled.then(result => typeof result === 'string' ? result : result.text, (err: unknown) => `that did not work: ${err instanceof Error ? err.message : String(err)}`)
      .then(text => {
        const kept = closedCut(text, LANDED_CHARS, (whole, room) => whole.slice(0, room)), cut = kept !== text
        if (gateClosed || give('landed', `The ${call.name}${LANDED_HEAD}`) === undefined) return
        crossed += byteSize(kept)
        land(landedResult(call.name, cut ? `${kept}\n${give('tool', LENGTH_LINE) ?? ''}` : kept))
      })
    detached.add(back)
    void back.finally(() => detached.delete(back))
    return steerText(STILL_RUNNING, said)
  }
  const hostCall = (call: ToolSessionCall, args: Record<string, unknown>): Promise<Outcome> => { hosts++; callWritten(); return new Promise<Outcome>((answer, fail) => {
    const response = current(), at = Date.now()
    if (signal.aborted) { fail(signal.reason); return }
    if (gateClosed) { answer(''); return }
    if (++response.calls > RESPONSE_CALLS) { answer(give('refusal', OUT_OF_CALLS) ?? ''); return }
    let answered = false, waiting = false
    const drop = (error: unknown = signal.reason): void => { if (signal.aborted && !answered) { answered = true; fail(error) } else reply('') }
    const reply = (outcome: Outcome): void => {
      if (!answered) { answered = true; answer(outcome); if (waiting) { detached.add(decided); void decided.finally(() => detached.delete(decided)) } }
      else if (!gateClosed && textOf(outcome)) land(landedResult(call.name, textOf(outcome)))
    }
    const turnWaiting = (): Promise<void> => {
      response.turned.delete(turnLater)
      if (!waiting) {
        waiting = true
        give('waiting', '')
        if (!response.waiting) { response.waiting = true; for (const go of [...response.turned]) go() }
      }
      const settled = settle(response, at)
      if (!answered && response.own === undefined && !response.late && !gateClosed) reply(give('waiting', STILL_RUNNING, true) ?? '')
      return settled
    }
    const turnLater = (): void => { void turnWaiting() }
    const holds = together.has(call.name) ? READ_BYTES : RESULT_BYTES
    const early = !response.waiting && !gateStopped && responses.every(one => one.started || !one.applied) && estimate() + reserved + holds <= line.stop ? runCall(call, args) : undefined
    void early?.catch(() => undefined)
    reserved += holds
    const decided = inSequence(async () => {
      try {
        response.turned.delete(turnLater)
        if (gateClosed || signal.aborted) return drop()
        if (!waiting && (gateStopped || estimate() >= line.stop)) await turnWaiting()
        let ran: Outcome | undefined
        if (!waiting) {
          ran = await (early ?? runCall(call, args))
          if (gateClosed || signal.aborted) return drop()
          if (estimate() + sized(response, ran) <= line.stop) return reply(withFinished(cross(response, ran, line.stop - estimate()).outcome))
          await turnWaiting()
        } else await settle(response, at)
        if (gateClosed || signal.aborted) return drop()
        const lowered = response.own !== undefined
        const value = lowered ? Math.min(estimate(), response.own! + crossed - response.from) : estimate()
        if (value >= line.stop || !lowered && gateStopped) return reply(refuse() ? give('waiting', OUT_OF_CALLS, true) ?? '' : '')
        const outcome = ran ?? await runCall(call, args)
        if (gateClosed || signal.aborted) return drop()
        const result = cross(response, outcome, line.stop - value)
        if (result.cut) gateStopped = true
        reply(result.outcome)
      } catch (err) {
        if (!signal.aborted) reply(`that did not work: ${err instanceof Error ? err.message : String(err)}`)
        else drop(err)
      } finally { reserved -= holds }
    })
    if (response.waiting) void turnWaiting()
    else response.turned.add(turnLater)
  }).finally(() => { hosts--; ready() }) }
  const sessionCalls = calls.map((call): ToolSessionCall => ({ ...call, run: args => hostCall(call, args) }))
  const promptInput = { task, flags: sessionFlags(deps.tools, { native: options.native, lookup: options.lookup }), persona: options.persona, memory: options.memory, history: options.history, onScreen: options.onScreen, context: options.context, resume: options.resume, skills: options.skills }
  const built = promptFor(promptInput)
  let checkedAt = Date.now()
  const watchdog = setInterval(() => {
    const elapsed = Date.now() - checkedAt
    checkedAt = Date.now()
    if (waitingForPerson()) {
      for (const call of running) call.at += elapsed
      if (leads) working += elapsed
      return
    }
    const overdue = [...running].find(call => {
      const budget = toolBudgetMs(call.name)
      return budget !== null && Date.now() - call.at > budget
    })
    if (overdue) {
      stalled = true
      stallNote = new ToolOverBudget(overdue.name, toolBudgetMs(overdue.name)!).message
      lifetime.abort(new Error(stallNote))
    }
  }, 5_000)
  const job: ToolSessionJob = {
    onUsage: tokens => {
      if (!Number.isSafeInteger(tokens) || tokens <= 0) return
      tokensUsed += tokens
      options.onUsage?.(tokens)
      if (!budgetWarned && tokensUsed >= tokenBudget * 0.8 && tokensUsed < tokenBudget) {
        budgetWarned = true
        budgetWarning = give('once', BUDGET_WARNING)
      }
      if (tokensUsed >= tokenBudget) {
        budgetExhausted = true
        lifetime.abort(new Error(budgetNote))
      }
    },
    workdir: deps.workdir,
    system: built.system,
    prompt: built.prompt,
    ...(built.opening ? { opening: built.opening } : {}),
    ...(options.session ? { sessionKey: options.session } : {}),
    tier: MODEL_TIER[options.role ?? 'lead'],
    ...(options.native ? { native: {
      ...options.native,
      decide: async (name, input, signal) => {
        const cost = nativeCost(name, input)
        if (typeof cost !== 'number') return { behavior: 'deny', ...(cost ? { message: cost } : {}) }
        queued++; deciding++
        try {
          const decision = await options.native!.decide(name, input, signal)
          if (decision.behavior === 'allow') { countNative(name, input, cost); decidedNatives.push(name) }
          return decision
        } finally { deciding--; queued = Math.max(0, queued - 1); if (!queued) ready() }
      },
      onCall: (name, input) => {
        if (signal.aborted) return
        const asked = decidedNatives.indexOf(name)
        if (asked >= 0) decidedNatives.splice(asked, 1)
        else {
          const cost = nativeCost(name, input)
          countNative(name, input, NATIVE_OUTPUT_BYTES)
          if (typeof cost !== 'number') return cost
        }
        const step: AgentLoopStep | undefined = ['Bash', 'PowerShell', 'Shell', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)
          ? { tool: name, args: { ...input }, observation: 'that did not work: Dispatched; completion is unconfirmed. Do not repeat this action.', committed: true } : undefined
        if (step) steps.push(step)
        running.add({ name, at: Date.now(), native: true, step }); queued++; callWritten()
        const refused = options.native!.onCall?.(name, input)
        return asked < 0 && refused ? refused : undefined
      },
      onResult: (name, ok) => {
        const active = [...running].find(call => call.native && call.name === name)
        if (!active) return
        if (active.step) active.step.observation = ok ? 'Native action completed.' : NATIVE_PARTIAL
        running.delete(active); queued = Math.max(0, queued - 1); if (!queued) ready(); options.native!.onResult?.(name, ok)
      },
    } } : {}),
    tools: sessionCalls,
    onResponseStart: () => {
      shown = false
      writing = 0
      callText = ''
      ready()
      const applied = reports.splice(0), response = openResponse(false, applied.length)
      inSequence(() => {
        response.from = crossed
        response.started = true
        for (const report of applied) { anchor = { value: report.tokens, from: report.response.from }; gateStopped = estimate() >= line.stop }
        options.onMetric?.({ kind: 'host', operation: 'response-start', counts: { estimate: estimate(), stopped: gateStopped ? 1 : 0 } })
      })
    },
    onCallInput: tokens => {
      const response = current()
      reports.push({ response, tokens })
      maxCallInput = Math.max(maxCallInput, tokens)
      if (!response.late && response.own === undefined) { response.own = tokens; response.ownAt = Date.now(); wake(response) }
    },
    give: (row, text) => give(row, text),
    onContextReset: () => { compactPage() },
    onStart: () => { working = Date.now(); options.onStart?.() },
    maxCalls: options.maxCalls ?? (browser ? CALL_CEILING : planned ? 120 : SESSION_MAX_CALLS),
    onToken: (text: string) => { if (!text || closed !== undefined) return; callText += text; spoke = true; if (text.trim()) shown = true; if (held) held.push(() => options.onToken?.(text)); else options.onToken?.(text) },
    onSteerable: (next) => { cutCall = next; if (next) ready(); options.onSteerable?.(next) },
    onInput: written => { if (!written) writing++; const say = saying ? saidFirst(written) : undefined; if (say === undefined || closed !== undefined) return; saying = false; if (held) held.push(() => options.onSay?.(say)); else options.onSay?.(say) },
    onReset: (...args: Parameters<NonNullable<typeof options.onReset>>) => { spoke = false; saying = args[0] !== undefined && SAYS.has(args[0]); if (closed !== undefined || !options.onReset) return; if (held) held.push(() => options.onReset!(...args)); else options.onReset(...args) },
    signal: AbortSignal.any([signal, runEnd.signal]),
    ...(options.session && spent.delete(options.session) ? { fresh: true } : {}),
  }
  const firstBytes = (sent: ToolSessionJob): number => deps.engine.firstCallBytes?.(sent) ?? byteSize([sent.system, sent.opening ?? '', sent.prompt, JSON.stringify(sent.tools.map(({ name, description, argsSchema }) => ({ name, description, argsSchema })))].join(''))
  const counted = (): number => firstBytes(job) + (job.native ? line.vendor.on : line.vendor.off)
  const rebuild = (made: { system: string; prompt: string; opening?: string }): void => { job.system = made.system; job.prompt = made.prompt; if (made.opening) job.opening = made.opening; else delete job.opening }
  if (job.native && counted() > line.stop) {
    delete job.native
    rebuild(promptFor({ ...promptInput, flags: sessionFlags(deps.tools, { lookup: options.lookup }) }))
  }
  const firstLine = line.ceiling - EXTRA_BYTES
  const fixed = firstBytes({ ...job, prompt: '', opening: undefined }) + (job.native ? line.vendor.on : line.vendor.off)
  for (let room = firstLine - fixed; counted() > firstLine && room > 0; room -= counted() - firstLine) {
    rebuild(promptFor({ ...promptInput, flags: sessionFlags(deps.tools, { native: job.native, lookup: options.lookup }), room }))
  }
  const firstCallCount = counted()
  job.firstCallCount = firstCallCount
  job.inputCeiling = line.ceiling
  if (options.warm) {
    clearInterval(watchdog)
    if (job.fresh) spent.add(options.session!)
    else await deps.engine.warm?.(job)
    return { answer: '', steps, fellBack: false }
  }
  anchor = { value: firstCallCount, from: 0 }
  gateStopped = firstCallCount > line.stop
  extra = EMITTERS.filter(one => one.charge === 'start').reduce((sum, one) => sum + one.texts.reduce((bytes, text) => bytes + byteSize(text), 0), 0)
  const freshJob = (): ToolSessionJob => {
    const message = heldMessages.at(-1)
    const rebuilt = message ? promptFor({ task: message, flags: sessionFlags([], { lookup: options.lookup }), persona: options.persona, memory: options.memory, history: [...options.history ?? [], { role: 'user', text: task }, ...heldMessages.slice(0, -1).map(text => ({ role: 'user' as const, text }))], onScreen: options.onScreen, context: options.context, resume: options.resume, skills: options.skills }) : built
    return { ...job, native: undefined, onResponseStart: undefined, onCallInput: undefined, system: rebuilt.system, prompt: rebuilt.prompt, tools: [], signal, fresh: true }
  }
  let session: ToolSessionResult
  let end!: () => void
  const ended = new Promise<ToolSessionResult>(resolve => {
    end = () => resolve({ answer: '' })
    signal.addEventListener('abort', end, { once: true })
    if (signal.aborted) end()
  })
  const cutText = (said: string[], back: string[]): string => {
    const natives = [...running].filter(one => one.native)
    for (const one of natives) { if (one.step) one.step.observation = NATIVE_PARTIAL; running.delete(one); queued = Math.max(0, queued - 1) }
    const notes = [shown && !part ? CUT_SHOWN : '', natives.length ? CUT_COMMAND : ''].filter(Boolean).map(note => give('message', note, true) ?? '')
    if (shown) job.onReset?.()
    shown = false
    return steerText([...back, ...notes].filter(Boolean).join('\n\n'), said)
  }
  const hear = async (): Promise<void> => {
    while (steered && !listening.aborted) {
      await steered(listening)
      wordsWait = writing > 0
      while (!listening.aborted && !cuttable()) await new Promise<void>(go => { nudges.add(go); listening.addEventListener('abort', () => go(), { once: true }) })
      wordsWait = false
      if (listening.aborted) return
      const said = takeSteer()
      if (!said.length) continue
      const back = finished.splice(0)
      if (await cutCall!(cutText(said, back)).catch(() => false)) renew()
      else { unread.push(...said); finished.unshift(...back) }
    }
  }
  void hear()
  const cutToFinish = async (): Promise<void> => {
    while (!finishTold && !listening.aborted) {
      if (cuttable()) { if (await cutCall!([...finished.splice(0), finishLine()].join('\n\n')).catch(() => false)) return; finishTold = false }
      await new Promise<void>(go => { nudges.add(go); listening.addEventListener('abort', () => go(), { once: true }) })
    }
  }
  if (options.finishNow?.aborted) void cutToFinish()
  else options.finishNow?.addEventListener('abort', () => void cutToFinish(), { once: true })
  try {
    signal.throwIfAborted()
    const run = runTools(job)
    session = await Promise.race([run, ended, reopened, new Promise<ToolSessionResult>(resolve => { close = resolve })])
    if (gateClosed && closed === undefined && !signal.aborted) {
      runEnd.abort(new Error('The tool session has ended.'))
      void run.catch(() => undefined)
      session = await Promise.race([runTools(freshJob()), ended])
    }
    if (closed !== undefined) { const stop = () => lifetime.abort(new Error('The tool session has ended.')), limit = setTimeout(stop, CLOSE_TAIL_MS); void run.catch(() => undefined).finally(() => { clearTimeout(limit); stop() }) }
    const followUp = async (prompt: string): Promise<boolean> => {
      const earlier = session, said = spoke
      spoke = false
      working = Date.now()
      const next = await Promise.race([runTools({ ...job, fresh: false, prompt }), ended])
      const wrote = spoke
      if (wrote) session = next
      else { session = { ...earlier, ...(next.error ? { error: next.error, ...(next.errorKind ? { errorKind: next.errorKind } : {}) } : {}) }; spoke = said }
      return wrote
    }
    let lateLeft = LATE_STEER_ROUNDS
    const takeLate = async (): Promise<boolean> => {
      let took = false
      while ((lateLeft > 0 || detached.size || finished.length) && closed === undefined && !gateClosed && !signal.aborted && !session.error && !asked) {
        const quiet = new AbortController()
        await Promise.race([Promise.all(detached), ended, ...(lateLeft > 0 && detached.size && steered ? [steered(AbortSignal.any([listening, quiet.signal]))] : [])]).finally(() => quiet.abort())
        const late = takeSteer(), back = finished.splice(0)
        if (!late.length && !back.length) { if (detached.size && !listening.aborted) continue; break }
        lateLeft--; took = true
        exhausted = false; extended = false; startedCalls = 0
        await followUp([...back, ...(late.length ? [steerText('', late)] : [])].join('\n\n'))
      }
      return took
    }
    await takeLate()
    if (closed === undefined && !gateClosed && !signal.aborted && !session.error && !asked && !spoke && session.note) {
      await followUp(UNSAID_NOTE)
      await takeLate()
    }
    const owes = (): string | undefined => closed === undefined && !gateClosed && !signal.aborted && !session.error && !asked ? options.owed?.() : undefined
    for (let owed = owes(), round = 0; owed && round < OWED_ROUNDS; owed = owes(), round++) {
      const answered = session, said: boolean = spoke
      held = [...held ?? [], () => options.onReset?.()]
      const wrote = await followUp(owed)
      if (options.unhanded?.(wrote)) { held = undefined; session = answered; spoke = said }
      else release()
      await takeLate()
    }
  } finally {
    heard.abort()
    if (closed === undefined) closeGate()
    if (options.session && (gateStopped || refusals)) spent.add(options.session)
    options.onMetric?.({ kind: 'host', operation: 'session-inputs', counts: { firstCallCount, maxCallInput, extra } })
    options.onSteerable?.(null)
    clearInterval(watchdog)
    unfinishedCalls = queued > 0
    if (closed === undefined) { if (!signal.aborted) release(); lifetime.abort(new Error('The tool session has ended.')) }
    signal.removeEventListener('abort', end)
    running.clear(); queued = 0
    options.onMetric?.({ kind: 'host', operation: 'runtime-and-model-overhead', ms: Math.max(0, Math.round(Date.now() - started - toolMs)) })
  }
  if (options.signal?.aborted) throw options.signal.reason ?? new Error('canceled')
  if (closed !== undefined) return { answer: withoutSecrets(closed, task), steps, files: outputCards(steps, closed, deps.workdir), fellBack: false, tokensUsed }
  if (budgetExhausted) { const text = session.answer.trim(); return { answer: withoutSecrets(text, task), steps, files: outputCards(steps, text, deps.workdir), fellBack: false, tokensUsed, budgetExhausted: true, incomplete: [budgetNote, collection.summary()].filter(Boolean).join('\n\n') } }
  if (asked) {
    const { question, options: choices } = asked as { question: string; options: string[] }
    return { answer: withoutSecrets(question, task), steps, fellBack: false, asked: true, options: choices }
  }
  if (stalled) {
    options.onMetric?.({ kind: 'host', operation: 'tool-deadline' })
    const text = session.answer.trim()
    return { answer: withoutSecrets(text, task), steps, files: outputCards(steps, text, deps.workdir), fellBack: false, incomplete: stallNote }
  }
  if (session.error) throw new EngineCallError(session.error, session.errorKind ?? classifyEngineError(session.error))
  const finish = collection.finish()
  if (finish?.status === 'blocked') { const text = session.answer.trim() || finish.summary; return { answer: withoutSecrets(text, task), steps, files: outputCards(steps, text, deps.workdir), fellBack: false, asked: true } }
  const incomplete = [collection.unverified(), finish?.status === 'partial' ? finish.summary : undefined].filter(Boolean).join('\n\n') || (!finish && collection.open() ? 'Registered collection items remain unverified.' : unfinishedCalls ? 'The session ended before all requested tool results were verified.' : (options.lookup ? undefined : finalDesktopFailure(steps)) ?? evidenceFault(steps) ?? officeWriteUnverified(steps) ?? officeArithmeticFault(steps))
  const stopped = exhausted || startedCalls >= (extended ? CALL_CEILING : allowance())
  const answer = session.answer.trim()
  return { answer: withoutSecrets(answer, task), steps, files: outputCards(steps, answer, deps.workdir), fellBack: false, ...(stopped ? { stopped: 'calls' as const } : {}), ...(incomplete ? { incomplete } : {}) }
}

export async function runBot(deps: AgentLoopDeps, task: string, options: AgentLoopOptions = {}): Promise<AgentLoopResult> {
  if (options.onToolStart) deps = { ...deps, tools: deps.tools.map((tool): AgentLoopDeps['tools'][number] => ({
    ...tool,
    run: (args, context) => { options.onToolStart!(tool.name); return tool.run(args, context) },
    ...(tool.runRich ? { runRich: (args, context) => { options.onToolStart!(tool.name); return tool.runRich!(args, context) } } : {}),
  })) }
  const session = !!deps.engine.runTools && options.guided === false
  const start = performance.now()
  try { return await (session ? runToolSession(deps, task, options) : runAgentLoop(deps, task, options)) }
  finally { options.onMetric?.({ kind: 'turn', operation: session ? 'session' : 'step', ms: Math.round(performance.now() - start) }) }
}
