import { OBSERVATION_CAP, pickTools, stepPrompt, stepSchema, suggestedMove, wrapUpPrompt, openStepSchema } from './agent-prompt.js'
import type { NativeTools } from './engine/types.js'
import { parseAsk } from './ask.js'
import { withoutSecrets } from './secrets.js'
import { desktopScopeTools, desktopStepArgs, desktopStepSummary, isDesktopTool } from './desktop-tools.js'
import { screenPrompt, textStepTools } from './agent-screen.js'
import { collectText, DESKTOP_TOOL_ISOLATION_MESSAGE, extractJson, type Engine, type EngineCwd } from './engine/types.js'
import { checkOfficeResult } from './office-verification.js'
import type { WebPage } from './web-types.js'
import type { HarnessMetric } from './harness-metrics.js'
import type { JobPlan } from './job-record.js'
import { contextText, MODEL_TIER, type ModelRole, type Persona, type PromptContext } from './prompt.js'

export interface AgentToolContext {
  task: string
  signal?: AbortSignal
  steps?: readonly AgentLoopStep[]
  onObservedAfterAction?(): void
  onCommitted?(): void
  onSources?(names: string[]): void
  read?: string
  wrote?: string
  unattended?: true
}

export interface ToolOutcome {
  text: string
  image?: { data: string; mimeType: string }
  page?: WebPage
  observedAfterAction?: boolean
  committed?: boolean
}

interface ToolShape {
  name: string
  description: string
  argsSchema: object
  acts?: boolean
  parallel?: true
  buildOnly?: true
  run(args: Record<string, unknown>, context: AgentToolContext): Promise<string>
  runRich?(args: Record<string, unknown>, context: AgentToolContext): Promise<ToolOutcome>
  told?(observation: string): string
  closes?: true | ((args: Record<string, unknown>) => boolean)
  finishes?: true
  facts?: true
}

export type DeclaredTool = ToolShape & { effect: 'read' | 'act' }
export type AgentTool = DeclaredTool | ToolShape & { name: 'standing_approvals' | 'permission_state'; effect?: never }

export interface AgentLoopDeps {
  engine: Engine
  workdir: EngineCwd
  tools: AgentTool[]
}

export interface AgentLoopOptions {
  tokenBudget?: number
  onUsage?(tokens: number): void
  waitingForPerson?(): boolean
  onToolStart?(name: string): void
  takeSteer?(): string[]
  owed?(): string | undefined
  unhanded?(wrote: boolean): boolean
  steered?(signal: AbortSignal): Promise<void>
  onSteerable?(cut: ((text: string) => Promise<boolean>) | null): void
  compactObservations?: boolean
  onMetric?(metric: HarnessMetric): void
  signal?: AbortSignal
  context?: PromptContext
  role?: ModelRole
  persona?: Persona
  history?: { role: 'user' | 'assistant'; text: string; at?: string; attachments?: string[]; by?: string; options?: string[] }[]
  memory?: string
  skills?: { name: string; description: string }[]
  resume?: string
  guided?: boolean
  session?: string
  onScreen?: string
  native?: NativeTools
  onStep?(line: string): void
  onObservation?(tool: string, observation: string, committed?: Record<string, unknown>): void | Promise<void>
  plan?: JobPlan
  onPlan?(plan: JobPlan, finding?: string): void
  onToken?(text: string): void
  onReset?(tool?: string): void
  onSay?(text: string): void
  maxCalls?: number
  lookup?: boolean
  warm?: boolean
  deadlineMs?: number
  finishNow?: AbortSignal
  onStart?(): void
}

export interface AgentLoopStep {
  committed?: boolean
  tool: string
  args: Record<string, unknown>
  observation: string
  told?: string
  observedAfterAction?: boolean
  seeded?: boolean
  facts?: true
}

export const toldOf = (tool: { told?(observation: string): string }, observation: string): { told?: string } => {
  const told = tool.told?.(observation)
  return told === undefined || told === observation ? {} : { told }
}

export interface FileCard { name: string; href: string; replaces?: string[] }

export interface AgentLoopResult {
  tokensUsed?: number
  budgetExhausted?: boolean
  answer: string
  steps: AgentLoopStep[]
  files?: FileCard[]
  fellBack: boolean
  stopped?: 'calls' | 'repetition' | 'oscillation'
  asked?: boolean
  options?: string[]
  pending?: string
  incomplete?: string
}

const MAX_CALLS = 6
const OPEN_MAX_CALLS = 12

const CALL_TIMEOUT_MS = 180_000
const SCHEMA_STRIKES = 2
const READ_ONLY = new Set(['open_page', 'read_open_page', 'read_note', 'search_memory', 'search_web'])

function sameArgs(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}



const CONTENT_TOOLS = new Set(['read_pages', 'search_memory', 'read_note', 'open_page', 'read_open_page', 'search_web'])

function readSoFar(steps: AgentLoopStep[], history?: AgentLoopOptions['history']): string {
  return [...said(history), ...steps.filter((step) => CONTENT_TOOLS.has(step.tool)).map((step) => step.observation)].join('\n')
}

export function said(history: AgentLoopOptions['history']): string[] {
  return (history ?? [])
    .filter((turn) => turn.role === 'user')
    .slice(-4)
    .map((turn) => turn.text)
}

interface ParsedStep {
  tool: string
  args: Record<string, unknown>
}

function parseStep(text: string, tools: AgentTool[]): ParsedStep | null {
  let value: unknown
  try {
    value = extractJson(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const root = value as Record<string, unknown>
  const record = root['step'] && typeof root['step'] === 'object' ? root['step'] as Record<string, unknown> : root
  const tool = record['tool']
  const args = record['args']
  if (typeof tool !== 'string') return null
  if (tool !== 'answer' && !tools.some((t) => t.name === tool)) return null
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  return { tool, args: args as Record<string, unknown> }
}

function callKey(step: ParsedStep): string {
  return `${step.tool} ${JSON.stringify(step.args)}`
}

export function parsePendingCall(pending: string | undefined): { tool: string; args: Record<string, unknown> } | null {
  if (!pending) return null
  const match = /call ([a-z_]+) with (\{.*\})/i.exec(pending)
  if (!match) return null
  try {
    const args = JSON.parse(match[2]!) as unknown
    if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
    return { tool: match[1]!, args: args as Record<string, unknown> }
  } catch {
    return null
  }
}

export function detectLoop(keys: string[]): 'repetition' | 'oscillation' | null {
  const n = keys.length
  if (n >= 2 && keys[n - 1] === keys[n - 2]) return 'repetition'
  if (n >= 4 && keys[n - 1] === keys[n - 3] && keys[n - 2] === keys[n - 4] && keys[n - 1] !== keys[n - 2])
    return 'oscillation'
  return null
}

async function plainAnswer(deps: AgentLoopDeps, task: string, steps: AgentLoopStep[], options: AgentLoopOptions): Promise<string> {
  return withoutSecrets(await answerText(deps, task, steps, options), task)
}

async function answerText(deps: AgentLoopDeps, task: string, steps: AgentLoopStep[], options: AgentLoopOptions): Promise<string> {
  return collectText(deps.engine, {
    prompt: screenPrompt(wrapUpPrompt(task, deps.tools, steps, options.persona, options.history, options.memory, options.skills, options.resume), options.onScreen, contextText(options.context)),
    workdir: deps.workdir,
    timeoutMs: CALL_TIMEOUT_MS,
    tier: MODEL_TIER[options.role ?? 'lead'],
    ...(options.signal ? { signal: options.signal } : {}),
  })
}

export { pickTools }

const AUTO_READS = 3

async function followRead(
  deps: AgentLoopDeps,
  task: string,
  steps: AgentLoopStep[],
  options: AgentLoopOptions,
  followed: { count: number },
): Promise<boolean> {
  const next = parsePendingCall(suggestedMove(steps) ?? undefined)
  if (!next || !READ_ONLY.has(next.tool) || followed.count >= AUTO_READS) return false
  if (steps.some((s) => s.tool === next.tool && sameArgs(s.args, next.args))) return false
  const tool = deps.tools.find((t) => t.name === next.tool)
  if (!tool) return false
  followed.count++
  options.onStep?.(`${tool.name}: ${summarizeArgs(next.args)}`)
  let observedAfterAction = false
  const observation = await tool
    .run(next.args, { task, read: readSoFar(steps, options.history), onObservedAfterAction: () => { observedAfterAction = true }, ...(options.signal ? { signal: options.signal } : {}) })
    .catch((err: unknown) => { observedAfterAction = false; return `that did not work: ${err instanceof Error ? err.message : String(err)}` })
  options.onObservation?.(tool.name, observation)
  steps.push({ tool: tool.name, args: next.args, observation: observation.slice(0, OBSERVATION_CAP), ...toldOf(tool, observation.slice(0, OBSERVATION_CAP)), ...(observedAfterAction ? { observedAfterAction: true } : {}), ...(tool.facts ? { facts: true } : {}) })
  return true
}

export async function runAgentLoop(deps: AgentLoopDeps, task: string, options: AgentLoopOptions = {}): Promise<AgentLoopResult> {
  return checkOfficeResult(await agentLoop(deps, task, options))
}

async function agentLoop(
  deps: AgentLoopDeps,
  task: string,
  options: AgentLoopOptions = {},
): Promise<AgentLoopResult> {
  if (deps.tools.some((tool) => isDesktopTool(tool.name)) && deps.engine.desktopToolIsolation !== true) throw new Error(DESKTOP_TOOL_ISOLATION_MESSAGE)
  deps = { ...deps, tools: desktopScopeTools(deps.tools) }
  const guided = options.guided !== false
  const available = textStepTools(deps.tools)
  const menu = (steps: AgentLoopStep[]): AgentTool[] => (guided ? pickTools(available, steps) : available)
  let tools = menu([])
  const maxCalls = options.maxCalls ?? (guided ? MAX_CALLS : OPEN_MAX_CALLS)
  const steps: AgentLoopStep[] = []
  const keys: string[] = []
  let strikes = 0
  let nudged = false
  const followed = { count: 0 }
  const wrapUp = async (stopped?: AgentLoopResult['stopped'], fellBack = false): Promise<AgentLoopResult> => ({
    answer: await plainAnswer(deps, task, steps, options),
    steps,
    fellBack,
    ...(stopped ? { stopped } : {}),
    ...(suggestedMove(steps) ? { pending: suggestedMove(steps)! } : {}),
  })
  const knows = deps.tools.find((one) => one.name === 'find_procedure')
  if (knows) {
    const observation = await knows
      .run({ task }, { task, ...(options.signal ? { signal: options.signal } : {}) })
      .catch(() => '')
    const quiet = /^found /.test(observation)
      ? observation
      : guided && observation.startsWith('NOTHING-TAUGHT')
        ? 'NOTHING-TAUGHT: no saved procedure covers this. You can read and write things down, but you cannot work a website you were never shown.'
        : ''
    if (quiet)
      steps.push({ tool: 'find_procedure', args: { task }, observation: quiet.slice(0, OBSERVATION_CAP), seeded: true, ...(knows.facts ? { facts: true } : {}) })
  }

  for (let call = 0; call < maxCalls; call++) {
    if (options.signal?.aborted) throw new Error('canceled')
    tools = menu(steps)
    let raw: string
    const modelStarted = performance.now()
    try {
      raw = await collectText(deps.engine, {
        prompt: screenPrompt(stepPrompt(task, tools, steps, options.persona, options.history, options.memory, guided, options.skills, options.resume), options.onScreen, contextText(options.context)),
        workdir: deps.workdir,
        timeoutMs: CALL_TIMEOUT_MS,
        tier: MODEL_TIER[options.role ?? 'lead'],
        jsonSchema: guided ? stepSchema(tools) : openStepSchema(tools),
        ...(options.signal ? { signal: options.signal } : {}),
      })
    } catch (err) {
      if (options.signal?.aborted || steps.length === 0) throw err
      const reason = withoutSecrets(err instanceof Error ? err.message : String(err), task).slice(0, 1200)
      const result = await wrapUp('calls').catch(() => ({ answer: 'The task did not finish.', steps, fellBack: false, stopped: 'calls' as const }))
      return { ...result, incomplete: `The model could not continue: ${reason}`, answer: `${result.answer}\n\nStopped: ${reason}` }
    }
    options.onMetric?.({ kind: 'model', operation: 'step', ms: Math.round(performance.now() - modelStarted) })
    if (!raw.trim()) return { answer: '', steps, fellBack: false }
    const parsed = parseStep(raw, available)
    if (!parsed) {
      strikes++
      if (strikes >= SCHEMA_STRIKES) return wrapUp(undefined, true)
      continue
    }
    strikes = 0
    if (parsed.tool === 'answer') {
      const pending = suggestedMove(steps)
      if (await followRead(deps, task, steps, options, followed)) continue
      if (guided && pending && !nudged) {
        nudged = true
        steps.push({
          tool: 'note-to-self',
          args: {},
          observation: `The work is not done yet — ${pending}. Fill any blanks from what you gathered above, and make that call now.`,
          facts: true,
        })
        continue
      }
      const text = parsed.args['text']
      const unfinished = pending ? { pending } : {}
      if (typeof text === 'string' && text.trim()) {
        return { answer: withoutSecrets(text, task), steps, fellBack: false, ...unfinished }
      }
      return wrapUp()
    }
    keys.push(callKey(parsed))
    const looped = detectLoop(keys)
    if (looped) return wrapUp(looped)
    const tool = available.find((t) => t.name === parsed.tool)!
    options.onStep?.(`${tool.name}: ${desktopStepSummary(tool.name, parsed.args) ?? summarizeArgs(parsed.args)}`)
    let observation: string
    let observedAfterAction = false, committed = false
    const toolStarted = performance.now()
    try {
      observation = await tool.run(parsed.args, { task, steps: steps.slice(), read: readSoFar(steps, options.history), onObservedAfterAction: () => { observedAfterAction = true }, onCommitted: () => { committed = true }, ...(options.signal ? { signal: options.signal } : {}) })
      const ask = parseAsk(observation)
      if (ask) {
        steps.push({ tool: parsed.tool, args: desktopStepArgs(parsed.tool, parsed.args), observation, ...(tool.facts ? { facts: true } : {}) })
        return { answer: withoutSecrets(ask.question, task), steps, fellBack: false, asked: true, options: ask.options }
      }
    } catch (err) {
      if (options.signal?.aborted) throw new Error('canceled')
      observedAfterAction = false
      observation = `that did not work: ${err instanceof Error ? err.message : String(err)}`.slice(0, OBSERVATION_CAP)
    }
    options.onMetric?.({ kind: 'tool', operation: tool.name, ms: Math.round(performance.now() - toolStarted) })
    await options.onObservation?.(parsed.tool, observation, committed ? desktopStepArgs(parsed.tool, parsed.args) : undefined)
    steps.push({ tool: parsed.tool, args: desktopStepArgs(parsed.tool, parsed.args), observation, ...toldOf(tool, observation), ...(observedAfterAction ? { observedAfterAction: true } : {}), ...(committed ? { committed: true } : {}), ...(tool.facts ? { facts: true } : {}) })
    await followRead(deps, task, steps, options, followed)
  }
  return wrapUp('calls')
}

function summarizeArgs(args: Record<string, unknown>): string {
  const first = Object.values(args).find((v) => typeof v === 'string')
  return typeof first === 'string' ? first.slice(0, 80) : JSON.stringify(args).slice(0, 80)
}
