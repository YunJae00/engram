import { actionFailure } from './desktop-outcome.js'
import { compactView, DESK_NOT_APP, deskPlanPrompt, LEFT_FOR_PERSON, parseDeskPlan, plannedSoFar, resolveTarget, viewText, type AgentTool, type DeskAction, type DeskControl, type DeskObservation, type DeskSkills, type DeskSkillStep, type DeskStep, type DeskView, type ToolSessionCall } from 'core'

export const DESK_MAX_ACTIONS = 25
export const DESK_MAX_CALLS = 12
export const DESK_LOOK_CALLS = 4
export const DESK_HOLD_MS = 1500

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
  plan(prompt: string, signal: AbortSignal, heard?: (soFar: string) => void): Promise<unknown>
  observation(snapshot: string): DeskObservation | undefined
  windows(): Promise<{ name: string; aliases?: string[]; foreground?: boolean }[]>
  said(signal: AbortSignal): Promise<void>
  sound(signal: AbortSignal): Promise<void>
  step(kind: DeskAction['do'], app: string): void
  look?(prompt: string, calls: ToolSessionCall[], signal: AbortSignal): Promise<unknown>
  skills?: DeskSkills
}

type Cause = 'stop' | 'steer'
type Outcome = { ok: true; control?: DeskControl } | { end: DeskStatus; reason: string } | { fact: string }

const SNAPSHOT = /snapshot ([a-f0-9]{32})/
const SCROLL = { ArrowUp: 'scroll_up', ArrowDown: 'scroll_down', ArrowLeft: 'scroll_left', ArrowRight: 'scroll_right' } as const
const short = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 200)
const LOOK_TOOLS = ['look_desktop', 'desktop_action'] as const
const KIND_DO = { click: 'press', type: 'set', replace: 'set', scroll: 'scroll', key: 'key' } as const
const delivered = (result: Record<string, unknown> | undefined): DeskStep['delivery'] =>
  result?.['delivery'] === 'not_delivered' || result?.['delivery'] === 'delivery_uncertain' ? result['delivery'] : 'delivered'
const learned = (action: DeskAction, control?: DeskControl): DeskSkillStep =>
  ({ do: action.do, id: null, name: control?.name ?? action.name, role: control?.role ?? action.role, text: action.text, reader: action.reader, key: action.key, app: action.app, expect: null })

const ended = (signal: AbortSignal): Promise<never> => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))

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
  const over = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
  const hold = { until: undefined as Promise<void> | undefined, timer: undefined as ReturnType<typeof setTimeout> | undefined }
  const hear = (): void => {
    void inputs.sound(listening.signal).then(() => {
      if (listening.signal.aborted) return
      hold.until = new Promise<void>(resolve => { hold.timer = setTimeout(resolve, DESK_HOLD_MS) }).then(() => { hold.until = undefined; hear() })
    })
  }
  hear()
  const unheld = async (): Promise<void> => { while (hold.until && !signal.aborted) await Promise.race([hold.until, over]) }
  const steps: DeskStep[] = [], facts: string[] = []
  const tiers = { t0: 0, t1: 0, t2: 0, ms: 0 }
  const listed = await inputs.windows()
  const open = listed.map(one => one.name), asked = inputs.goal.toLocaleLowerCase()
  const named = listed.filter(one => [one.name, ...one.aliases ?? []].some(name => name.trim() && asked.includes(name.trim().toLocaleLowerCase())))
  const front = inputs.app ?? (named.length === 1 ? named[0] : listed.find(one => one.foreground))?.name
  let view: DeskView = { snapshot: '', app: inputs.app ?? '', window: '', open, controls: [], more: 0, bare: false }
  let acted = 0, cacheable = true, identity = '', readOnce = false
  const made: DeskSkillStep[] = [], places = new Set<string>()
  const canLook = !!inputs.look && LOOK_TOOLS.every(name => inputs.tools.some(tool => tool.name === name))

  const finish = (status: DeskStatus, extra: { question?: string; reason?: string } = {}): DeskResult => {
    listening.abort()
    clearTimeout(hold.timer)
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
    identity = observed?.identity ?? ''
    readOnce = true
    if (!observed) return { fact: `read: ${short(text)}` }
    view = compactView(observed, app, open)
    return { ok: true }
  }

  const step = async (action: DeskAction, index: number, epoch: number): Promise<Outcome> => {
    await unheld()
    if (run.epoch !== epoch || signal.aborted) return { end: 'stopped', reason: 'discarded' }
    if (acted >= DESK_MAX_ACTIONS) return { end: 'out_of_budget', reason: 'actions' }
    if (action.do === 'chat') return { end: 'blocked', reason: DESK_NOT_APP }
    if (action.do === 'open') {
      acted++
      inputs.step('open', action.app!)
      const opened = await call('open_app', { app: action.app }, epoch)
      if (opened === undefined) return { end: 'stopped', reason: 'discarded' }
      steps.push({ do: 'open', target: action.app!, delivery: 'delivered' })
      const failed = actionFailure('open_app', { app: action.app }, parsed(opened) ?? {})
      if (failed) return { fact: `open: ${failed}` }
      const after = await read(action.app!, epoch)
      return 'fact' in after ? { fact: `open: ${short(opened)}` } : after
    }
    if (!view.app) return { fact: 'no_app: open an app first' }
    if (action.do === 'find') { inputs.step('find', view.app); return read(view.app, epoch, action.text!) }
    if (action.do === 'wait') {
      inputs.step('wait', view.app)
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
    const observed = inputs.observation(view.snapshot)?.controls.find(one => one.id === control.id)
    if (observed?.secret) cacheable = false
    const held = observed?.value
    const args = action.do === 'set' ? { ...base, text: action.text, reader: action.reader, ...held ? { expected: held } : {} }
      : action.do === 'key' ? { ...base, key: action.key }
        : action.do === 'scroll' ? { ...base, action: SCROLL[action.key as keyof typeof SCROLL] }
          : base
    const name = action.do === 'set' ? 'app_set' : 'app_press'
    acted++
    inputs.step(action.do, view.app)
    let text: string | undefined
    try { text = await call(name, args, epoch) }
    catch (error) {
      if (signal.aborted) { steps.push({ do: action.do, target: control.name, delivery: 'delivery_uncertain' }); return { end: 'stopped', reason: 'cancelled' } }
      throw error
    }
    if (text === undefined) { steps.push({ do: action.do, target: control.name, delivery: 'not_delivered' }); return { end: 'stopped', reason: 'discarded' } }
    const result = parsed(text)
    steps.push({ do: action.do, target: control.name, delivery: delivered(result) })
    if (result?.[LEFT_FOR_PERSON]) return { end: 'needs_person', reason: LEFT_FOR_PERSON }
    if (result?.['error'] === 'policy_denied') return { end: 'blocked', reason: 'policy_denied' }
    const now = typeof result?.['appNow'] === 'string' ? seen(result['appNow'], view.app) : { fact: `result: ${short(text)}` }
    if (result?.['error']) return { fact: `${String(result['error'])}: ${short(String(result['hint'] ?? result['message'] ?? ''))}` }
    const failed = result && actionFailure(name, args, result)
    if (failed) return { fact: `${action.do} ${JSON.stringify(control.name)} not confirmed: ${failed}` }
    return 'ok' in now ? { ok: true, control } : now
  }

  const keep = (action: DeskAction, before: string | undefined, control?: DeskControl): void => {
    made.push(learned(action, control))
    if (before !== undefined) places.add(before)
    places.add(identity)
  }

  const done = async (): Promise<DeskResult> => {
    const [app] = places
    if (inputs.skills && cacheable && !tiers.t2 && made.length && places.size === 1 && app) {
      const target = (next?: DeskSkillStep): DeskSkillStep['expect'] => next?.name && next.role ? { name: next.name, role: next.role } : null
      await inputs.skills.record(app, inputs.goal, made.map((one, index) => ({ ...one, expect: target(made[index + 1]) }))).catch(() => undefined)
    }
    return finish('done')
  }

  const replay = async (skills: DeskSkills): Promise<DeskResult | undefined> => {
    const app = identity
    const skill = app ? await skills.find(app, inputs.goal) : undefined
    if (skill?.app !== app) return undefined
    for (const [index, saved] of skill.steps.entries()) {
      tiers.t0++
      const before = readOnce ? identity : undefined
      const ran = await step(saved, index, run.epoch)
      const outcome: Outcome = 'end' in ran || identity === app ? ran : { fact: `wrong_app: ${JSON.stringify(view.app)}` }
      if ('end' in outcome) return finish(outcome.end, { reason: outcome.reason })
      if ('fact' in outcome) cacheable = false
      if ('fact' in outcome || (saved.expect && 'miss' in resolveTarget(view, saved.expect))) {
        await skills.failed(app, inputs.goal)
        facts.push(`replay_stopped: step ${index + 1} of ${skill.steps.length}${'fact' in outcome ? ` ${outcome.fact}` : ''}`)
        return undefined
      }
      keep(saved, before, outcome.control)
    }
    return done()
  }

  let halt: { end: DeskStatus; reason: string } | undefined
  let pictures = 0
  const lookCalls = (epoch: number): ToolSessionCall[] => {
    return LOOK_TOOLS.map(name => {
      const tool = inputs.tools.find(one => one.name === name)!
      return {
        name, description: tool.description, argsSchema: tool.argsSchema,
        run: async (args: Record<string, unknown>) => {
          await unheld()
          if (run.epoch !== epoch || signal.aborted || halt) return 'refused: the run has ended'
          if (name === 'look_desktop') {
            if (pictures++) return 'refused: one picture per escalation, and it was already taken'
            if (!tool.runRich) return tool.run(args, { ...inputs.context, signal })
            const seen = await tool.runRich(args, { ...inputs.context, signal })
            return seen.image ? { text: seen.text, image: seen.image } : seen.text
          }
          if (acted >= DESK_MAX_ACTIONS) { halt = { end: 'out_of_budget', reason: 'actions' }; return 'refused: out of actions' }
          acted++
          const kind = KIND_DO[args['kind'] as keyof typeof KIND_DO] ?? 'press'
          inputs.step(kind, view.app)
          const text = await tool.run(args, { ...inputs.context, signal })
          const result = parsed(text)
          steps.push({ do: kind, delivery: delivered(result) })
          if (result?.[LEFT_FOR_PERSON]) halt = { end: 'needs_person', reason: LEFT_FOR_PERSON }
          else if (result?.['error'] === 'policy_denied') halt = { end: 'blocked', reason: 'policy_denied' }
          return text
        },
      }
    })
  }

  try {
    if (front) {
      const first = await read(front, run.epoch)
      tiers.t0++
      if ('end' in first) return finish(first.end, { reason: first.reason })
      if ('fact' in first) facts.push(first.fact)
      const replayed = 'ok' in first && inputs.app && inputs.skills && await replay(inputs.skills)
      if (replayed) return replayed
    }
    let invalid = 0, last = '', escalate = false
    const mayLook = (): boolean => canLook && !!view.app && !tiers.t2
    while (true) {
      if (signal.aborted) return finish('stopped')
      if (tiers.t1 + tiers.t2 >= DESK_MAX_CALLS) return finish('out_of_budget', { reason: 'calls' })
      const epoch = run.epoch
      const looking = mayLook() && (escalate || view.bare)
      escalate = false
      await unheld()
      if (signal.aborted) return finish('stopped')
      const prompt = deskPlanPrompt({ goal: inputs.goal, recent: steps, facts, view })
      if (looking) tiers.t2++
      else tiers.t1++
      const seen = view
      const fed: DeskAction[] = []
      let queue = Promise.resolve<Outcome>({ ok: true })
      const feed = (actions: readonly DeskAction[]): void => {
        for (const action of actions.slice(fed.length)) {
          const index = fed.push(action) - 1
          queue = queue.then(async before => {
            if (!('ok' in before)) return before
            const place = readOnce ? identity : undefined
            const outcome = await step(action, index, epoch)
            if ('ok' in outcome) keep(action, place, outcome.control)
            return outcome
          })
          queue.catch(() => undefined)
        }
      }
      const asked = looking ? inputs.look!(prompt, lookCalls(epoch), signal) : inputs.plan(prompt, signal, soFar => feed(plannedSoFar(soFar, seen)))
      asked.catch(() => undefined)
      const raw = await Promise.race([asked, ended(signal)]).catch(async (error: unknown) => { await queue; throw error })
      await unheld()
      if (run.epoch !== epoch || signal.aborted) { await queue; return finish('stopped') }
      if (halt) return finish(halt.end, { reason: halt.reason })
      if (looking) {
        const after = await read(view.app, epoch)
        if ('end' in after) return finish(after.end, { reason: after.reason })
      }
      const whole = parseDeskPlan(raw, fed.length ? seen : view)
      const checked = 'plan' in whole && fed.some((action, at) => JSON.stringify(action) !== JSON.stringify(whole.plan.actions[at])) ? { invalid: 'changed' } : whole
      if ('plan' in checked) feed(checked.plan.actions)
      const outcome = await queue
      if ('end' in outcome) return finish(outcome.end, { reason: outcome.reason })
      if ('fact' in outcome) {
        cacheable = false
        if (outcome.fact === last) {
          if (!mayLook()) return finish('blocked', { reason: short(outcome.fact) })
          escalate = true
        }
        facts.push(last = outcome.fact)
      }
      if ('invalid' in checked) {
        facts.push(`invalid: ${checked.invalid}`)
        if (++invalid < 2) continue
        if (mayLook()) { escalate = true; invalid = 0; continue }
        return finish('blocked', { reason: `invalid_${checked.invalid}` })
      }
      invalid = 0
      const { plan } = checked
      if (!plan.actions.length) {
        if (plan.done) return done()
        if (plan.vision && mayLook()) { escalate = true; continue }
        if (plan.vision || view.bare) return finish('blocked', { reason: 'needs_vision', ...plan.say ? { question: plan.say } : {} })
        return finish('needs_person', { question: plan.say! })
      }
    }
  } catch (error) {
    if (signal.aborted) return finish('stopped')
    return finish('blocked', { reason: short(error instanceof Error ? error.message : String(error)) })
  }
}
