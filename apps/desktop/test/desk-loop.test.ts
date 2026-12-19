import { describe, expect, it, vi } from 'vitest'
import type { AgentTool, DeskAction, DeskObservation } from 'core'
import { DESK_MAX_ACTIONS, DESK_MAX_CALLS, deskLoop, type DeskLoopInputs } from '../src/main/desk-loop.js'

type Control = DeskObservation['controls'][number]
const field = (id: string, name: string, value = ''): Control => ({ id, type: 'Edit', name, value, can: { set: true, press: false }, enabled: true, offscreen: false, focused: false, secret: false })
const button = (id: string, name: string): Control => ({ id, type: 'Button', name, can: { set: false, press: true }, enabled: true, offscreen: false, focused: false, secret: false })
const act = (over: Partial<DeskAction>): DeskAction => ({ do: 'wait', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, ...over })
const plan = (actions: DeskAction[], over: Record<string, unknown> = {}) => ({ say: null, actions, vision: false, done: false, ...over })

function scriptedDesk(controls: Control[], answers: Record<string, (args: Record<string, unknown>) => Record<string, unknown> | undefined> = {}) {
  const seen = new Map<string, DeskObservation>()
  let count = 0
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const scan = (): string => {
    const snapshot = (++count).toString(16).padStart(32, '0')
    seen.set(snapshot, { title: 'Fixture', snapshot, controls: structuredClone(controls) })
    return `Fixture [window:7:0] — snapshot ${snapshot} (person elsewhere)\ncontrols (${controls.length}):`
  }
  const tool = (name: string, run: (args: Record<string, unknown>) => string | Promise<string>): AgentTool => ({ name, description: name, argsSchema: {}, effect: 'act', run: async (args, context) => { context.signal?.throwIfAborted(); calls.push({ name, args }); return run(args) } })
  const acted = (name: string) => (args: Record<string, unknown>): string => {
    const answer = answers[name]?.(args)
    if (answer) return JSON.stringify(answer)
    if (name !== 'app_set') return JSON.stringify({ pressed: 'ax', appNow: scan() })
    controls.find(one => one.id === args['control'])!.value = String(args['text'])
    return JSON.stringify({ landed: true, exact: true, value: args['text'], appNow: scan() })
  }
  const tools = [tool('app_read', scan), tool('app_set', acted('app_set')), tool('app_press', acted('app_press')), tool('open_app', () => 'Opened Fixture'), tool('app_text', () => '{"text":""}')]
  return { tools, calls, observation: (snapshot: string) => seen.get(snapshot) }
}

function inputs(desk: ReturnType<typeof scriptedDesk>, plans: unknown[], over: Partial<DeskLoopInputs> = {}): DeskLoopInputs & { prompts: string[] } {
  const prompts: string[] = []
  return {
    goal: 'Write the update and post it', app: 'Fixture', tools: desk.tools, context: { task: 'post the update' }, observation: desk.observation,
    windows: async () => ['Fixture', 'Notes'], said: () => new Promise(() => undefined),
    plan: async prompt => { prompts.push(prompt); return plans.shift() ?? plan([], { done: true }) },
    prompts, ...over,
  }
}

describe('desk loop', () => {
  it('runs a three-action batch with one planner call and three tool calls', async () => {
    const desk = scriptedDesk([field('c1', 'Title'), field('c2', 'Body'), button('c3', 'Post')])
    const run = inputs(desk, [plan([act({ do: 'set', id: 'c1', text: 'Weekly', reader: 'people' }), act({ do: 'set', name: 'Body', role: 'Edit', text: 'All good', reader: 'people' }), act({ do: 'press', name: 'Post', role: 'Button' })])])
    const result = await deskLoop(run)
    expect(result.status).toBe('done')
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set', 'app_set', 'app_press'])
    expect(desk.calls[2]!.args).toMatchObject({ app: 'Fixture', control: 'c2', text: 'All good', reader: 'people' })
    expect(result.tiers.t1).toBe(2)
    expect(result.steps).toEqual([{ do: 'set', target: 'Title', delivery: 'delivered' }, { do: 'set', target: 'Body', delivery: 'delivered' }, { do: 'press', target: 'Post', delivery: 'delivered' }])
    expect(run.prompts[1]).toContain('c2 Edit "Body" [s] ="All good"')
    expect(result.screen).toContain('c3 Button "Post" [p]')
  })

  it('replaces a field that holds text by passing its whole current value, not the shortened one in the view', async () => {
    const long = 'a draft that is longer than the forty characters the view keeps'
    const desk = scriptedDesk([field('c1', 'Title', long)])
    await deskLoop(inputs(desk, [plan([act({ do: 'set', id: 'c1', text: 'Weekly', reader: 'app' })])]))
    expect(desk.calls[1]!.args).toMatchObject({ control: 'c1', text: 'Weekly', expected: long })
  })

  it('stops between actions: the next action is never called', async () => {
    const stop = new AbortController()
    const desk = scriptedDesk([field('c1', 'Title'), button('c2', 'Post')], { app_set: () => { stop.abort(); return undefined } })
    const result = await deskLoop(inputs(desk, [plan([act({ do: 'set', id: 'c1', text: 'Hi', reader: 'app' }), act({ do: 'press', name: 'Post', role: 'Button' })])], { context: { task: 't', signal: stop.signal } }))
    expect(result.status).toBe('stopped')
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set'])
  })

  it('a message from the person interrupts and drops the queued actions', async () => {
    let heard!: () => void
    const desk = scriptedDesk([field('c1', 'Title'), button('c2', 'Post')], { app_set: () => { heard(); return undefined } })
    const result = await deskLoop(inputs(desk, [plan([act({ do: 'set', id: 'c1', text: 'Hi', reader: 'app' }), act({ do: 'press', name: 'Post', role: 'Button' })])], { said: () => new Promise(resolve => { heard = resolve }) }))
    expect(result.status).toBe('interrupted')
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set'])
  })

  it('drops a plan that arrives after the person spoke', async () => {
    let heard!: () => void
    const desk = scriptedDesk([button('c2', 'Post')])
    const result = await deskLoop(inputs(desk, [], { said: () => new Promise(resolve => { heard = resolve }), plan: async () => { heard(); await Promise.resolve(); return plan([act({ do: 'press', id: 'c2' })]) } }))
    expect(result.status).toBe('interrupted')
    expect(desk.calls.map(one => one.name)).toEqual(['app_read'])
  })

  it('a consequential press the gate refuses ends blocked and nothing else is tried', async () => {
    const desk = scriptedDesk([button('c2', 'Send'), button('c3', 'Archive')], { app_press: () => ({ error: 'policy_denied', delivery: 'not_delivered' }) })
    const result = await deskLoop(inputs(desk, [plan([act({ do: 'press', id: 'c2' }), act({ do: 'press', name: 'Archive', role: 'Button' })])]))
    expect(result).toMatchObject({ status: 'blocked', reason: 'policy_denied', steps: [{ do: 'press', target: 'Send', delivery: 'not_delivered' }] })
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_press'])
  })

  it('words left for the person end the run as needs_person', async () => {
    const desk = scriptedDesk([button('c2', 'Send')], { app_press: () => ({ left_for_person: true, pressed: false, delivery: 'not_delivered' }) })
    expect((await deskLoop(inputs(desk, [plan([act({ do: 'press', id: 'c2' })])]))).status).toBe('needs_person')
  })

  it('an ambiguous target is not acted on; the planner gets the fact and its question is returned', async () => {
    const desk = scriptedDesk([button('c1', 'Reply'), button('c2', 'Reply'), field('c3', 'Note')])
    const run = inputs(desk, [plan([act({ do: 'set', id: 'c3', text: 'ok', reader: 'app' }), act({ do: 'press', name: 'Reply', role: 'Button' })]), plan([], { say: 'Which thread should get the reply?' })])
    const result = await deskLoop(run)
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set'])
    expect(run.prompts[1]).toContain('facts: target_ambiguous: 2 controls named "Reply"')
    expect(result).toMatchObject({ status: 'needs_person', question: 'Which thread should get the reply?' })
  })

  it('two invalid plans in a row end blocked without a picture', async () => {
    const desk = scriptedDesk([button('c2', 'Post')])
    const run = inputs(desk, [plan([]), { say: null }])
    const result = await deskLoop(run)
    expect(result).toMatchObject({ status: 'blocked', reason: 'invalid_shape' })
    expect(run.prompts[1]).toContain('facts: invalid: empty')
    expect(desk.calls.map(one => one.name)).toEqual(['app_read'])
  })

  it('refuses the action after the budget and the planner call after the budget', async () => {
    const many = scriptedDesk([button('c2', 'Next')])
    const pressing = Array.from({ length: 10 }, () => plan(Array.from({ length: 6 }, (_, index) => act({ do: 'press', ...index ? { name: 'Next', role: 'Button' } : { id: 'c2' } }))))
    const spent = await deskLoop(inputs(many, pressing))
    expect(spent).toMatchObject({ status: 'out_of_budget', reason: 'actions' })
    expect(many.calls.filter(one => one.name === 'app_press')).toHaveLength(DESK_MAX_ACTIONS)
    const waiting = scriptedDesk([button('c2', 'Next')])
    const plans = Array.from({ length: 20 }, () => plan([act({ do: 'wait' })]))
    const planner = vi.fn(async () => plans.shift())
    const talked = await deskLoop(inputs(waiting, [], { plan: planner }))
    expect(talked).toMatchObject({ status: 'out_of_budget', reason: 'calls' })
    expect(planner).toHaveBeenCalledTimes(DESK_MAX_CALLS)
  })

  it('opens an app by its name when none was given, then reads it', async () => {
    const desk = scriptedDesk([field('c1', 'Note')])
    const result = await deskLoop(inputs(desk, [plan([act({ do: 'open', app: 'Fixture' }), act({ do: 'set', name: 'Note', role: 'Edit', text: 'milk', reader: 'app' })])], { app: undefined }))
    expect(result.status).toBe('done')
    expect(desk.calls.map(one => one.name)).toEqual(['open_app', 'app_read', 'app_set'])
  })

  it.each([
    ['the text did not take', { landed: false, exact: false, value: 'old draft' }],
    ['the field reads back different text', { landed: true, exact: false, value: 'Status upd' }],
    ['the window was still changing', { landed: true, exact: true, value: 'Status update', stillChanging: 'still_changing' }],
  ])('a set that is not confirmed (%s) never lets the queued send run; the planner gets the fact', async (_, answer) => {
    const desk = scriptedDesk([field('c1', 'Message', 'old draft'), button('c2', 'Send'), button('c3', 'Archive')], { app_set: () => answer })
    const run = inputs(desk, [plan([act({ do: 'set', id: 'c1', text: 'Status update', reader: 'people' }), act({ do: 'press', name: 'Send', role: 'Button' }), act({ do: 'press', name: 'Archive', role: 'Button' })]), plan([], { say: 'The message field does not keep the text.' })])
    const result = await deskLoop(run)
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set'])
    expect(run.prompts[1]).toContain('set "Message" not confirmed:')
    expect(result).toMatchObject({ status: 'needs_person', steps: [{ do: 'set', target: 'Message' }] })
  })

  it.each([
    ['an error', { error: 'action_failed', delivery: 'delivered_unverified', hint: 'not verified' }],
    ['a press that did not land', { landed: false, pressed: 'none' }],
    ['a stale read-back', { pressed: 'ax', observationMayBeStale: true }],
    ['no visible effect', { pressed: 'ax', noEffect: true }],
  ])('any action that fails mid-batch (%s) drops the rest of the batch', async (_, answer) => {
    const desk = scriptedDesk([button('c1', 'Bold'), field('c2', 'Body'), button('c3', 'Post')], { app_press: args => args['control'] === 'c1' ? answer : undefined })
    const run = inputs(desk, [plan([act({ do: 'press', id: 'c1' }), act({ do: 'set', name: 'Body', role: 'Edit', text: 'x', reader: 'app' }), act({ do: 'press', name: 'Post', role: 'Button' })])])
    await deskLoop(run)
    expect(desk.calls.slice(0, 2).map(one => one.name)).toEqual(['app_read', 'app_press'])
    expect(run.prompts[1]).toMatch(/facts: .*(action_failed|not confirmed)/)
  })

  it('the same failure twice in a row ends blocked instead of trying again', async () => {
    const desk = scriptedDesk([field('c1', 'Message'), button('c2', 'Send')], { app_set: () => ({ landed: false, exact: false, value: '' }) })
    const again = () => plan([act({ do: 'set', id: 'c1', text: 'Hi', reader: 'people' }), act({ do: 'press', name: 'Send', role: 'Button' })])
    const result = await deskLoop(inputs(desk, [again(), again(), again()]))
    expect(result).toMatchObject({ status: 'blocked' })
    expect(result.reason).toContain('not confirmed')
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set', 'app_set'])
  })

  it('an app that does not open is a fact, not a read', async () => {
    const desk = scriptedDesk([field('c1', 'Note')])
    const tools = desk.tools.map(one => one.name === 'open_app' ? { ...one, run: async () => JSON.stringify({ opened: false, reason: 'not installed' }) } : one)
    const run = inputs(desk, [plan([act({ do: 'open', app: 'Fixture' }), act({ do: 'set', name: 'Note', role: 'Edit', text: 'milk', reader: 'app' })]), plan([], { say: 'Fixture is not installed.' })], { app: undefined, tools })
    expect(await deskLoop(run)).toMatchObject({ status: 'needs_person' })
    expect(run.prompts[1]).toContain('open: could not open Fixture')
    expect(desk.calls).toEqual([])
  })

  it('never calls a tool that was not handed to it', async () => {
    const desk = scriptedDesk([button('c2', 'Post')])
    const result = await deskLoop(inputs(desk, [plan([act({ do: 'press', id: 'c2' })])], { tools: desk.tools.filter(one => one.name !== 'app_press') }))
    expect(result).toMatchObject({ status: 'blocked', reason: 'tool_unavailable app_press' })
    expect(desk.calls.map(one => one.name)).toEqual(['app_read'])
  })
})
