import { actionFailure } from './desktop-outcome.js'
import { compactView, deskPlanPrompt, LEFT_FOR_PERSON, parseDeskPlan, resolveTarget, viewText, type AgentTool, type DeskAction, type DeskObservation, type DeskStep, type DeskView } from 'core'

export const DESK_MAX_ACTIONS = 25
export const DESK_MAX_CALLS = 12

export type DeskStatus = 'done' | 'needs_person' | 'blocked' | 'stopped' | 'interrupted' | 'out_of_budget'
export interface DeskResult {
  status: DeskStatus
  steps: DeskStep[]
  screen: string
  question?: string
  reason?: string
  tiers: { t0: number; t1: number; t2: number; ms: number }
}

export interface DeskLoopInputs {
  goal: string
  app?: string
  tools: readonly AgentTool[]
  context: Parameters<AgentTool['run']>[1]
  plan(prompt: string, signal: AbortSignal): Promise<unknown>
  observation(snapshot: string): DeskObservation | undefined
  windows(): Promise<string[]>
  said(signal: AbortSignal): Promise<void>
}

type Cause = 'stop' | 'steer'
type Outcome = { ok: true } | { end: DeskStatus; reason: string } | { fact: string }

const SNAPSHOT = /snapshot ([a-f0-9]{32})/
const SCROLL = { ArrowUp: 'scroll_up', ArrowDown: 'scroll_down', ArrowLeft: 'scroll_left', ArrowRight: 'scroll_right' } as const
const short = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 200)

function parsed(text: string): Record<string, unknown> | undefined {
  try { const value: unknown = JSON.parse(text); return value && typeof value === 'object' ? value as Record<string, unknown> : undefined } catch { return undefined }
}

export async function deskLoop(inputs: DeskLoopInputs): Promise<DeskResult> {
  const started = performance.now()
  const outer = inputs.context.signal ?? new AbortController().signal
  const run = { epoch: 0, cause: undefined as Cause | undefined, abort: new AbortController() }
  const bump = (cause: Cause): void => { run.epoch++; run.cause ??= cause; run.abort.abort(cause) }
  const stopping = (): void => bump('stop')
  outer.addEventListener('abort', stopping, { once: true })
  const listening = new AbortController()
  void inputs.said(listening.signal).then(() => { if (!listening.signal.aborted) bump('steer') })
  const signal = AbortSignal.any([outer, run.abort.signal])
  const steps: DeskStep[] = [], facts: string[] = []
  const tiers = { t0: 0, t1: 0, t2: 0, ms: 0 }
  const open = await inputs.windows()
  let view: DeskView = { snapshot: '', app: inputs.app ?? '', window: '', open, controls: [], more: 0, bare: false }
  let acted = 0

  const finish = (status: DeskStatus, extra: { question?: string; reason?: string } = {}): DeskResult => {
    listening.abort()
    outer.removeEventListener('abort', stopping)
    const ended = run.cause === 'stop' || outer.aborted ? 'stopped' : run.cause === 'steer' ? 'interrupted' : status
    return { status: ended, steps, screen: viewText(view), ...ended === status ? extra : {}, tiers: { ...tiers, ms: Math.round(performance.now() - started) } }
  }

  const call = async (name: string, args: Record<string, unknown>, epoch: number): Promise<string | undefined> => {
    if (run.epoch !== epoch || signal.aborted) return undefined
    const tool = inputs.tools.find(one => one.name === name)
    if (!tool) throw new Error(`tool_unavailable ${name}`)
    return tool.run(args, { ...inputs.context, signal })
  }

  const read = async (app: string, epoch: number, find?: string): Promise<Outcome> => {
    const text = await call('app_read', { app, ...find ? { find } : {} }, epoch)
    if (text === undefined) return { end: 'stopped', reason: 'discarded' }
    return seen(text, app)
  }

  const seen = (text: string, app: string): Outcome => {
    const snapshot = SNAPSHOT.exec(text)?.[1]
    const observed = snapshot ? inputs.observation(snapshot) : undefined
    if (!observed) return { fact: `read: ${short(text)}` }
    view = compactView(observed, app, open)
    return { ok: true }
  }

  const step = async (action: DeskAction, index: number, epoch: number): Promise<Outcome> => {
    if (run.epoch !== epoch || signal.aborted) return { end: 'stopped', reason: 'discarded' }
    if (acted >= DESK_MAX_ACTIONS) return { end: 'out_of_budget', reason: 'actions' }
    if (action.do === 'open') {
      acted++
      const opened = await call('open_app', { app: action.app }, epoch)
      if (opened === undefined) return { end: 'stopped', reason: 'discarded' }
      steps.push({ do: 'open', target: action.app!, delivery: 'delivered' })
      const failed = actionFailure('open_app', { app: action.app }, parsed(opened) ?? {})
      if (failed) return { fact: `open: ${failed}` }
      const after = await read(action.app!, epoch)
      return 'fact' in after ? { fact: `open: ${short(opened)}` } : after
    }
    if (!view.app) return { fact: 'no_app: open an app first' }
    if (action.do === 'find') return read(view.app, epoch, action.text!)
    if (action.do === 'wait') {
      const waited = await call('app_text', { app: view.app, settleSeconds: 1 }, epoch)
      return waited === undefined ? { end: 'stopped', reason: 'discarded' } : read(view.app, epoch)
    }
    const focused = view.controls.find(control => control.focused)
    const found = action.do === 'key' && !action.id && !action.name
      ? focused ? { control: focused } : { miss: 'none' as const, count: 0 }
      : resolveTarget(view, index === 0 ? action : { name: action.name, role: action.role })
    if ('miss' in found) return { fact: found.miss === 'ambiguous' ? `target_ambiguous: ${found.count} controls named ${JSON.stringify(action.name)}` : `target_missing: ${JSON.stringify(action.name ?? action.id ?? 'focused')}` }
    const control = found.control
    const base = { app: view.app, snapshot: view.snapshot, control: control.id }
    const held = inputs.observation(view.snapshot)?.controls.find(one => one.id === control.id)?.value
    const args = action.do === 'set' ? { ...base, text: action.text, reader: action.reader, ...held ? { expected: held } : {} }
      : action.do === 'key' ? { ...base, key: action.key }
        : action.do === 'scroll' ? { ...base, action: SCROLL[action.key as keyof typeof SCROLL] }
          : base
    const name = action.do === 'set' ? 'app_set' : 'app_press'
    acted++
    let text: string | undefined
    try { text = await call(name, args, epoch) }
    catch (error) {
      if (signal.aborted) { steps.push({ do: action.do, target: control.name, delivery: 'delivery_uncertain' }); return { end: 'stopped', reason: 'cancelled' } }
      throw error
    }
    if (text === undefined) { steps.push({ do: action.do, target: control.name, delivery: 'not_delivered' }); return { end: 'stopped', reason: 'discarded' } }
    const result = parsed(text)
    const delivery = result?.['delivery'] === 'not_delivered' || result?.['delivery'] === 'delivery_uncertain' ? result['delivery'] : 'delivered'
    steps.push({ do: action.do, target: control.name, delivery })
    if (result?.[LEFT_FOR_PERSON]) return { end: 'needs_person', reason: LEFT_FOR_PERSON }
    if (result?.['error'] === 'policy_denied') return { end: 'blocked', reason: 'policy_denied' }
    const now = typeof result?.['appNow'] === 'string' ? seen(result['appNow'], view.app) : { fact: `result: ${short(text)}` }
    if (result?.['error']) return { fact: `${String(result['error'])}: ${short(String(result['hint'] ?? result['message'] ?? ''))}` }
    const failed = result && actionFailure(name, args, result)
    return failed ? { fact: `${action.do} ${JSON.stringify(control.name)} not confirmed: ${failed}` } : now
  }

  try {
    if (inputs.app) {
      const first = await read(inputs.app, run.epoch)
      tiers.t0++
      if ('end' in first) return finish(first.end, { reason: first.reason })
      if ('fact' in first) facts.push(first.fact)
    }
    let invalid = 0, last = ''
    while (true) {
      if (signal.aborted) return finish('stopped')
      if (tiers.t1 >= DESK_MAX_CALLS) return finish('out_of_budget', { reason: 'calls' })
      const epoch = run.epoch
      tiers.t1++
      const raw = await inputs.plan(deskPlanPrompt({ goal: inputs.goal, recent: steps, facts, view }), signal)
      if (run.epoch !== epoch || signal.aborted) return finish('stopped')
      const checked = parseDeskPlan(raw, view)
      if ('invalid' in checked) {
        facts.push(`invalid: ${checked.invalid}`)
        if (++invalid >= 2) return finish('blocked', { reason: `invalid_${checked.invalid}` })
        continue
      }
      invalid = 0
      const { plan } = checked
      if (!plan.actions.length) {
        if (plan.done) return finish('done')
        if (plan.vision || view.bare) return finish('blocked', { reason: 'needs_vision', ...plan.say ? { question: plan.say } : {} })
        return finish('needs_person', { question: plan.say! })
      }
      for (const [index, action] of plan.actions.entries()) {
        const outcome = await step(action, index, epoch)
        if ('end' in outcome) return finish(outcome.end, { reason: outcome.reason })
        if ('fact' in outcome) {
          if (outcome.fact === last) return finish('blocked', { reason: short(outcome.fact) })
          facts.push(last = outcome.fact)
          break
        }
      }
    }
  } catch (error) {
    if (signal.aborted) return finish('stopped')
    return finish('blocked', { reason: short(error instanceof Error ? error.message : String(error)) })
  }
}
