import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { deskSkills, type AgentTool, type DeskAction, type DeskObservation, type DeskSkills, type ToolSessionCall, type VaultPaths } from 'core'
import { DESK_HOLD_MS, DESK_MAX_ACTIONS, DESK_MAX_CALLS, deskLoop, type DeskLoopInputs } from '../src/main/desk-loop.js'
import { personSounded, personSpoke, voiceOnset, voiceWords } from '../src/main/voice-onset.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

type Control = DeskObservation['controls'][number]
const field = (id: string, name: string, value = ''): Control => ({ id, type: 'Edit', name, value, can: { set: true, press: false }, enabled: true, offscreen: false, focused: false, secret: false })
const button = (id: string, name: string): Control => ({ id, type: 'Button', name, can: { set: false, press: true }, enabled: true, offscreen: false, focused: false, secret: false })
const act = (over: Partial<DeskAction>): DeskAction => ({ do: 'wait', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, ...over })
const plan = (actions: DeskAction[], over: Record<string, unknown> = {}) => ({ say: null, actions, vision: false, done: false, ...over })

const FIXTURE = 'com.example.fixture'
const known: Record<string, string> = { fixture: FIXTURE, 'canvas board': 'com.example.canvas', ledger: 'com.example.ledger' }
const byName = (app: string): string | undefined => known[app.toLowerCase().replace(/\s+/g, ' ').trim()]

function scriptedDesk(controls: Control[], answers: Record<string, (args: Record<string, unknown>) => Record<string, unknown> | undefined> = {}, identity: (app: string) => string | undefined = byName) {
  const seen = new Map<string, DeskObservation>()
  let count = 0
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const scan = (args: Record<string, unknown>): string => {
    const snapshot = (++count).toString(16).padStart(32, '0')
    const app = identity(String(args['app'] ?? ''))
    seen.set(snapshot, { title: 'Fixture', snapshot, controls: structuredClone(controls), ...app ? { identity: app } : {} })
    return `Fixture [window:7:0] — snapshot ${snapshot} (person elsewhere)\ncontrols (${controls.length}):`
  }
  const tool = (name: string, run: (args: Record<string, unknown>) => string | Promise<string>): AgentTool => ({ name, description: name, argsSchema: {}, effect: 'act', run: async (args, context) => { context.signal?.throwIfAborted(); calls.push({ name, args }); return run(args) } })
  const acted = (name: string) => (args: Record<string, unknown>): string => {
    const answer = answers[name]?.(args)
    if (answer) return JSON.stringify(answer)
    if (name !== 'app_set') return JSON.stringify({ pressed: 'ax', appNow: scan(args) })
    controls.find(one => one.id === args['control'])!.value = String(args['text'])
    return JSON.stringify({ landed: true, exact: true, value: args['text'], appNow: scan(args) })
  }
  const look: AgentTool = { ...tool('look_desktop', () => 'text only'), runRich: async (args, context) => { context.signal?.throwIfAborted(); calls.push({ name: 'look_desktop', args }); return { text: 'Fixture picture, snapshot p1', image: { data: 'aGk=', mimeType: 'image/png' } } } }
  const tools = [tool('app_read', scan), tool('app_set', acted('app_set')), tool('app_press', acted('app_press')), tool('open_app', () => 'Opened Fixture'), tool('app_text', () => '{"text":""}'), look, tool('desktop_action', args => JSON.stringify(answers['desktop_action']?.(args) ?? { done: true }))]
  return { tools, calls, observation: (snapshot: string) => seen.get(snapshot) }
}

function inputs(desk: ReturnType<typeof scriptedDesk>, plans: unknown[], over: Partial<DeskLoopInputs> = {}): DeskLoopInputs & { prompts: string[] } {
  const prompts: string[] = []
  return {
    goal: 'Write the update and post it', app: 'Fixture', tools: desk.tools, context: { task: 'post the update' }, observation: desk.observation,
    windows: async () => [{ name: 'Fixture' }, { name: 'Notes' }], said: () => new Promise(() => undefined), sound: () => new Promise(() => undefined), step: () => undefined,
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

  const heardIn = (channel: string): Pick<DeskLoopInputs, 'said' | 'sound'> => ({ said: signal => personSpoke(channel, signal), sound: signal => personSounded(channel, signal) })
  const batch = () => [plan([act({ do: 'set', id: 'c1', text: 'Hi', reader: 'app' }), act({ do: 'press', name: 'Post', role: 'Button' })]), plan([], { done: true })]

  it('each action it starts is reported once, as its kind and the app, before the tool is called; an action with no target is not reported', async () => {
    const desk = scriptedDesk([field('c1', 'Title'), button('c2', 'Post')])
    const seen: string[] = [], marks: number[] = []
    const result = await deskLoop(inputs(desk, [plan([act({ do: 'open', app: 'Fixture' }), act({ do: 'set', name: 'Title', role: 'Edit', text: 'Hi', reader: 'app' }), act({ do: 'press', name: 'Post', role: 'Button' }), act({ do: 'press', name: 'Nowhere', role: 'Button' })])], { app: undefined, step: (kind, app) => { marks.push(desk.calls.length); seen.push(`${kind} ${app}`) } }))
    expect(result.status).toBe('done')
    expect(desk.calls.map(one => one.name)).toEqual(['open_app', 'app_read', 'app_set', 'app_press'])
    expect(seen).toEqual(['open Fixture', 'set Fixture', 'press Fixture'])
    expect(marks).toEqual([0, 2, 3])
  })

  it('a sound with no words holds the queued actions and asks no plan, then the same actions run in order', async () => {
    const desk = scriptedDesk([field('c1', 'Title'), button('c2', 'Post')], { app_set: () => { voiceOnset('room-v'); return undefined } })
    const run = inputs(desk, batch(), heardIn('bot-room-v@bot-v'))
    const running = deskLoop(run)
    await vi.advanceTimersByTimeAsync(DESK_HOLD_MS - 1)
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set'])
    expect(run.prompts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    const result = await running
    expect(result.status).toBe('done')
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set', 'app_press'])
    expect(run.prompts).toHaveLength(2)
  })

  it('a sound heard while the plan is awaited holds the plan that follows it', async () => {
    const desk = scriptedDesk([field('c1', 'Title'), button('c2', 'Post')], { app_press: () => { voiceOnset('room-v'); return undefined } })
    const run = inputs(desk, batch(), heardIn('bot-room-v@bot-v'))
    const running = deskLoop(run)
    await vi.advanceTimersByTimeAsync(DESK_HOLD_MS - 1)
    expect(run.prompts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect((await running).status).toBe('done')
    expect(run.prompts).toHaveLength(2)
  })

  it('words heard within the hold interrupt the run, and the held actions never run', async () => {
    const desk = scriptedDesk([field('c1', 'Title'), button('c2', 'Post')], { app_set: () => { voiceOnset('room-v'); return undefined } })
    const run = inputs(desk, batch(), heardIn('bot-room-v@bot-v'))
    const running = deskLoop(run)
    await vi.advanceTimersByTimeAsync(DESK_HOLD_MS - 200)
    voiceWords('room-v')
    const result = await running
    expect(result.status).toBe('interrupted')
    await vi.advanceTimersByTimeAsync(DESK_HOLD_MS * 2)
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set'])
    expect(run.prompts).toHaveLength(1)
  })

  it.each([['words follow', true, 'interrupted'], ['no words follow', false, 'done']] as const)('a plan that comes back while the queue is held is not read until the hold lifts (%s)', async (_case, words, status) => {
    const desk = scriptedDesk([field('c1', 'Title')])
    const running = deskLoop(inputs(desk, [], { ...heardIn('bot-room-v@bot-v'), plan: async () => { voiceOnset('room-v'); return plan([], { done: true }) } }))
    let ended = false
    void running.then(() => { ended = true })
    await vi.advanceTimersByTimeAsync(DESK_HOLD_MS - 100)
    expect(ended).toBe(false)
    if (words) voiceWords('room-v')
    await vi.advanceTimersByTimeAsync(100)
    expect((await running).status).toBe(status)
  })

  it('a second sound after the hold has lifted holds again', async () => {
    let sounds = 0
    const desk = scriptedDesk([field('c1', 'Title'), field('c2', 'Body'), button('c3', 'Post')], { app_set: () => { sounds++; voiceOnset('room-v'); return undefined } })
    const running = deskLoop(inputs(desk, [plan([act({ do: 'set', id: 'c1', text: 'Hi', reader: 'app' }), act({ do: 'set', name: 'Body', role: 'Edit', text: 'There', reader: 'app' }), act({ do: 'press', name: 'Post', role: 'Button' })]), plan([], { done: true })], heardIn('bot-room-v@bot-v')))
    await vi.advanceTimersByTimeAsync(DESK_HOLD_MS)
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set', 'app_set'])
    await vi.advanceTimersByTimeAsync(DESK_HOLD_MS)
    expect((await running).status).toBe('done')
    expect(sounds).toBe(2)
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set', 'app_set', 'app_press'])
  })

  it('a sound or words in the room leave an app task of the bot\'s own background part running', async () => {
    const desk = scriptedDesk([field('c1', 'Title'), button('c2', 'Post')], { app_set: () => { voiceOnset('room-v'); voiceWords('room-v'); return undefined } })
    const result = await deskLoop(inputs(desk, batch(), heardIn('bot-room-v@bot-v~job-1~p1')))
    expect(result.status).toBe('done')
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'app_set', 'app_press'])
  })

  it('drops a plan that arrives after the person spoke', async () => {
    let heard!: () => void
    const desk = scriptedDesk([button('c2', 'Post')])
    const result = await deskLoop(inputs(desk, [], { said: () => new Promise(resolve => { heard = resolve }), plan: async () => { heard(); await Promise.resolve(); return plan([act({ do: 'press', id: 'c2' })]) } }))
    expect(result.status).toBe('interrupted')
    expect(desk.calls.map(one => one.name)).toEqual(['app_read'])
  })

  it('a message from the person ends the run at once, without waiting for a planner that is still thinking', async () => {
    let heard!: () => void, asked!: () => void
    const thinking = new Promise<void>(resolve => { asked = resolve })
    const desk = scriptedDesk([button('c2', 'Post')])
    const running = deskLoop(inputs(desk, [], { said: () => new Promise(resolve => { heard = resolve }), plan: () => { asked(); return new Promise(() => undefined) } }))
    await thinking
    heard()
    expect(await running).toMatchObject({ status: 'interrupted', steps: [] })
    expect(desk.calls.map(one => one.name)).toEqual(['app_read'])
  })

  it('a stop ends the run at once while the planner is still thinking, and a late planner failure goes nowhere', async () => {
    let fail!: (error: Error) => void, asked!: () => void
    const thinking = new Promise<void>(resolve => { asked = resolve })
    const turn = new AbortController()
    const desk = scriptedDesk([button('c2', 'Post')])
    const running = deskLoop(inputs(desk, [], { context: { task: 'post', signal: turn.signal }, plan: () => { asked(); return new Promise((_, reject) => { fail = reject }) } }))
    await thinking
    turn.abort()
    expect((await running).status).toBe('stopped')
    fail(new Error('session closed'))
    await Promise.resolve()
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

type Look = NonNullable<DeskLoopInputs['look']>
const picture = (after: unknown, act: Record<string, unknown> | null = { kind: 'click', snapshot: 'p1', x: 0.4, y: 0.6 }): Look & { sessions: number } => {
  const look = Object.assign(async (_prompt: string, calls: ToolSessionCall[]) => {
    look.sessions++
    const [shot, action] = calls
    await shot!.run({ app: 'Fixture' })
    if (act) await action!.run(act)
    return after
  }, { sessions: 0 })
  return look
}

describe('desk loop, one picture (Tier 2)', () => {
  it('a bare app goes straight to one picture; the session acts and the app is read again, with no planner call', async () => {
    const desk = scriptedDesk([])
    const planner = vi.fn(async () => plan([], { done: true }))
    const seen: { refused?: unknown; names?: string[] } = {}
    const look: Look = async (_prompt, calls) => {
      seen.names = calls.map(one => one.name)
      await calls[0]!.run({ app: 'Fixture' })
      seen.refused = await calls[0]!.run({ app: 'Fixture' })
      await calls[1]!.run({ kind: 'click', snapshot: 'p1', x: 0.5, y: 0.5 })
      return plan([], { done: true })
    }
    const result = await deskLoop(inputs(desk, [], { plan: planner, look }))
    expect(result).toMatchObject({ status: 'done', steps: [{ do: 'press', delivery: 'delivered' }], tiers: { t1: 0, t2: 1 } })
    expect(seen).toEqual({ names: ['look_desktop', 'desktop_action'], refused: 'refused: one picture per escalation, and it was already taken' })
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'look_desktop', 'desktop_action', 'app_read'])
    expect(planner).not.toHaveBeenCalled()
  })

  it.each([
    ['the plan asks for vision', () => [plan([], { vision: true })], [button('c2', 'Post')], 1],
    ['two invalid plans in a row', () => [plan([]), { say: null }], [button('c2', 'Post')], 2],
    ['the same failure twice in a row', () => Array.from({ length: 2 }, () => plan([act({ do: 'set', id: 'c1', text: 'Hi', reader: 'people' })])), [field('c1', 'Canvas')], 2],
  ])('escalates once when %s, then finishes from the picture', async (_, plans, controls, t1) => {
    const desk = scriptedDesk(controls, { app_set: () => ({ landed: false, exact: false, value: '' }) })
    const look = picture(plan([], { done: true }))
    const result = await deskLoop(inputs(desk, plans(), { look }))
    expect(result).toMatchObject({ status: 'done', tiers: { t1, t2: 1 } })
    expect(look.sessions).toBe(1)
  })

  it('a model without vision ends blocked on a bare app and never takes a picture', async () => {
    const desk = scriptedDesk([])
    const result = await deskLoop(inputs(desk, [plan([], { vision: true })]))
    expect(result).toMatchObject({ status: 'blocked', reason: 'needs_vision', tiers: { t1: 1, t2: 0 } })
    expect(desk.calls.map(one => one.name)).toEqual(['app_read'])
  })

  it('a picture that still cannot reach the goal ends blocked instead of escalating again', async () => {
    const desk = scriptedDesk([button('c2', 'Post')])
    const look = picture(plan([], { vision: true, say: 'The chart has no labels to read.' }), null)
    const result = await deskLoop(inputs(desk, [plan([], { vision: true })], { look }))
    expect(result).toMatchObject({ status: 'blocked', reason: 'needs_vision', question: 'The chart has no labels to read.', tiers: { t1: 1, t2: 1 } })
    expect(look.sessions).toBe(1)
  })

  it.each([
    ['returns an invalid plan', () => ({ say: null }), [plan([], { vision: true })]],
    ['asks to see again', () => plan([], { vision: true }), []],
    ['plans a step that keeps failing', () => plan([act({ do: 'press', id: 'gone' })]), [plan([act({ do: 'press', id: 'gone' })]), plan([act({ do: 'press', id: 'gone' })])]],
  ])('an app that stays bare after its one picture never gets a second one when the picture session %s', async (_, after, plans) => {
    const desk = scriptedDesk([])
    const look = picture(after(), null)
    const result = await deskLoop(inputs(desk, plans, { look }))
    expect(result.status).toBe('blocked')
    expect(look.sessions).toBe(1)
    expect(result.tiers.t2).toBe(1)
    expect(desk.calls.filter(one => one.name === 'look_desktop')).toHaveLength(1)
  })

  it('a click the gate refuses inside the picture session ends blocked, and the session can act no more', async () => {
    const desk = scriptedDesk([], { desktop_action: () => ({ error: 'policy_denied', delivery: 'not_delivered' }) })
    const later: unknown[] = []
    const look: Look = async (_prompt, calls) => {
      await calls[0]!.run({ app: 'Fixture' })
      await calls[1]!.run({ kind: 'click', snapshot: 'p1', x: 0.2, y: 0.2 })
      later.push(await calls[1]!.run({ kind: 'click', snapshot: 'p1', x: 0.3, y: 0.3 }))
      return plan([], { done: true })
    }
    const result = await deskLoop(inputs(desk, [], { look }))
    expect(result).toMatchObject({ status: 'blocked', reason: 'policy_denied', steps: [{ do: 'press', delivery: 'not_delivered' }] })
    expect(later).toEqual(['refused: the run has ended'])
    expect(desk.calls.filter(one => one.name === 'desktop_action')).toHaveLength(1)
  })

  it('a stop during the picture session ends the run stopped and the session acts no more', async () => {
    const stop = new AbortController()
    const desk = scriptedDesk([])
    const later: unknown[] = []
    const look: Look = async (_prompt, calls) => {
      await calls[0]!.run({ app: 'Fixture' })
      stop.abort()
      later.push(await calls[1]!.run({ kind: 'click', snapshot: 'p1', x: 0.2, y: 0.2 }))
      return plan([], { done: true })
    }
    const result = await deskLoop(inputs(desk, [], { look, context: { task: 't', signal: stop.signal } }))
    expect(result.status).toBe('stopped')
    expect(later).toEqual(['refused: the run has ended'])
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'look_desktop'])
  })
})

async function skillStore(): Promise<DeskSkills & { recorded: number }> {
  const paths = { cache: join(await mkdtemp(join(tmpdir(), 'engram-desk-loop-skills-')), '.engram') } as VaultPaths
  const real = deskSkills(paths)
  const store = { ...real, recorded: 0, record: async (...args: Parameters<DeskSkills['record']>) => { store.recorded++; return real.record(...args) } }
  return store
}

const posting = () => plan([act({ do: 'set', id: 'c1', text: 'Weekly numbers are in', reader: 'people' }), act({ do: 'press', name: 'Post', role: 'Button' })])
const board = () => [field('c1', 'Message'), button('c2', 'Post')]

describe('desk loop, skill cache', () => {
  it('a task done twice the same way runs the third time with zero planner calls and the same tool calls', async () => {
    const skills = await skillStore()
    const first = scriptedDesk(board()), second = scriptedDesk(board()), third = scriptedDesk(board())
    expect((await deskLoop(inputs(first, [posting()], { skills }))).tiers.t1).toBe(2)
    expect((await deskLoop(inputs(second, [posting()], { skills }))).tiers.t1).toBe(2)
    const planner = vi.fn(async () => plan([], { done: true }))
    const result = await deskLoop(inputs(third, [], { skills, plan: planner }))
    expect(planner).not.toHaveBeenCalled()
    expect(result).toMatchObject({ status: 'done', tiers: { t0: 3, t1: 0, t2: 0 }, steps: [{ do: 'set', target: 'Message', delivery: 'delivered' }, { do: 'press', target: 'Post', delivery: 'delivered' }] })
    expect(third.calls).toEqual(second.calls)
  })

  it('a replay whose next control is gone stops there and hands Tier 1 the replayed steps; a second miss forgets the skill', async () => {
    const skills = await skillStore()
    for (let round = 0; round < 2; round++) await deskLoop(inputs(scriptedDesk(board()), [posting()], { skills }))
    const moved = () => [field('c1', 'Message'), button('c2', 'Share')]
    const changed = scriptedDesk(moved())
    const run = inputs(changed, [plan([act({ do: 'press', name: 'Share', role: 'Button' })])], { skills })
    const result = await deskLoop(run)
    expect(changed.calls.map(one => one.name)).toEqual(['app_read', 'app_set', 'app_press'])
    expect(run.prompts[0]).toContain('recent: set Message delivered')
    expect(run.prompts[0]).toContain('facts: replay_stopped: step 1 of 2')
    expect(result.status).toBe('done')
    const relearned = vi.fn(async () => plan([], { done: true }))
    await deskLoop(inputs(scriptedDesk(moved()), [], { skills, plan: relearned }))
    expect(relearned).toHaveBeenCalled()
  })

  it('a cached send raises the card on every replay unless a standing approval already holds, and a decline ends it', async () => {
    const skills = await skillStore()
    const gate = { standing: false, asked: 0, answer: true }
    const gated = (controls: ReturnType<typeof board>) => scriptedDesk(controls, { app_press: () => {
      if (gate.standing) return undefined
      gate.asked++
      return gate.answer ? undefined : { error: 'policy_denied', delivery: 'not_delivered' }
    } })
    for (let round = 0; round < 2; round++) await deskLoop(inputs(gated(board()), [posting()], { skills }))
    expect(gate.asked).toBe(2)
    const planner = vi.fn(async () => plan([], { done: true }))
    expect((await deskLoop(inputs(gated(board()), [], { skills, plan: planner }))).status).toBe('done')
    expect(gate.asked).toBe(3)
    gate.standing = true
    expect((await deskLoop(inputs(gated(board()), [], { skills, plan: planner }))).status).toBe('done')
    expect(gate.asked).toBe(3)
    gate.standing = false
    gate.answer = false
    const declined = gated(board())
    expect(await deskLoop(inputs(declined, [], { skills, plan: planner }))).toMatchObject({ status: 'blocked', reason: 'policy_denied' })
    expect(gate.asked).toBe(4)
    expect(planner).not.toHaveBeenCalled()
  })

  it('never stores a run that touched a secret control, needed a picture, or did not end done', async () => {
    const skills = await skillStore()
    const secret = () => [{ ...field('c1', 'Password'), secret: true }, button('c2', 'Post')]
    await deskLoop(inputs(scriptedDesk(secret()), [plan([act({ do: 'set', id: 'c1', text: 'x', reader: 'app' }), act({ do: 'press', name: 'Post', role: 'Button' })])], { skills }))
    await deskLoop(inputs(scriptedDesk([]), [], { skills, look: picture(plan([], { done: true })) }))
    await deskLoop(inputs(scriptedDesk(board()), [plan([act({ do: 'press', id: 'c2' })]), plan([], { say: 'The post needs a channel first.' })], { skills }))
    expect(skills.recorded).toBe(0)
  })
})

describe('desk loop, skill cache is bound to one app', () => {
  const learn = async (skills: DeskSkills, over: Partial<DeskLoopInputs> = {}, plans = () => [posting()], desk = () => scriptedDesk(board())) => {
    for (let round = 0; round < 2; round++) await deskLoop(inputs(desk(), plans(), { skills, ...over }))
  }

  it('a task learned in one app never replays in a run that names no app or names another app', async () => {
    const skills = await skillStore()
    await learn(skills)
    for (const app of [undefined, 'Ledger']) {
      const desk = scriptedDesk(board())
      const planner = vi.fn(async () => plan([], { done: true }))
      const result = await deskLoop(inputs(desk, [], { skills, plan: planner, app }))
      expect(planner).toHaveBeenCalledOnce()
      expect(result.tiers.t1).toBe(1)
      expect(desk.calls.map(one => one.name)).toEqual(app ? ['app_read'] : [])
    }
  })

  it('never replays when the named app could not be read', async () => {
    const skills = await skillStore()
    await learn(skills)
    const desk = scriptedDesk(board())
    const unread = desk.tools.map(tool => tool.name === 'app_read' ? { ...tool, run: async () => 'No open window matches "Fixture".' } : tool)
    const planner = vi.fn(async () => plan([], { done: true }))
    await deskLoop(inputs(desk, [], { skills, plan: planner, tools: unread }))
    expect(planner).toHaveBeenCalledOnce()
    expect(desk.calls).toEqual([])
  })

  it('a run that opened its app is stored under that app and replays only when that app is named, and a run that worked in two apps is never stored', async () => {
    const skills = await skillStore()
    const opening = () => [plan([act({ do: 'open', app: 'Canvas Board' })]), posting()]
    await learn(skills, { app: undefined }, opening)
    const unnamed = vi.fn(async () => plan([], { done: true }))
    await deskLoop(inputs(scriptedDesk(board()), [], { skills, plan: unnamed, app: undefined }))
    expect(unnamed).toHaveBeenCalledOnce()
    const planner = vi.fn(async () => plan([], { done: true }))
    expect(await deskLoop(inputs(scriptedDesk(board()), [], { skills, plan: planner, app: 'canvas  board' }))).toMatchObject({ status: 'done', tiers: { t1: 0 } })
    expect(planner).not.toHaveBeenCalled()
    skills.recorded = 0
    const twoApps = () => [plan([act({ do: 'open', app: 'Canvas Board' }), act({ do: 'open', app: 'Ledger' })]), posting()]
    await learn(skills, { app: undefined, goal: 'Copy the totals over' }, twoApps)
    expect(skills.recorded).toBe(0)
  })

  it.each([
    ['read as one app', byName],
    ['could not say which app it was', (app: string) => app === 'Fixture' ? undefined : byName(app)],
  ])('a run whose window first %s and that then opened another app and finished there is never stored under either app', async (_, identity) => {
    const skills = await skillStore()
    const switching = () => [plan([act({ do: 'open', app: 'Canvas Board' })]), posting()]
    await learn(skills, {}, switching, () => scriptedDesk(board(), {}, identity))
    expect(skills.recorded).toBe(0)
    for (const app of ['Canvas Board', 'Fixture']) {
      const planner = vi.fn(async () => plan([], { done: true }))
      await deskLoop(inputs(scriptedDesk(board()), [], { skills, plan: planner, app }))
      expect(planner).toHaveBeenCalledOnce()
    }
  })

  it.each([
    ['reads as another app', 'com.example.elsewhere'],
    ['can no longer say which app it is', undefined],
  ])('a run whose window %s after a step is never stored, even when it ends done', async (_, later) => {
    const skills = await skillStore()
    const drifting = () => {
      let reads = 0
      return scriptedDesk(board(), {}, () => ++reads > 2 ? later : FIXTURE)
    }
    await learn(skills, {}, () => [posting()], drifting)
    expect(skills.recorded).toBe(0)
    const planner = vi.fn(async () => plan([], { done: true }))
    await deskLoop(inputs(scriptedDesk(board()), [], { skills, plan: planner }))
    expect(planner).toHaveBeenCalledOnce()
  })

  it('the same app name read as a different app never replays, and another name read as the learned app does', async () => {
    const skills = await skillStore()
    await learn(skills)
    const impostor = scriptedDesk(board(), {}, () => 'com.example.impostor')
    const planner = vi.fn(async () => plan([], { done: true }))
    expect(await deskLoop(inputs(impostor, [], { skills, plan: planner }))).toMatchObject({ status: 'done', tiers: { t0: 1, t1: 1 } })
    expect(planner).toHaveBeenCalledOnce()
    expect(impostor.calls.map(one => one.name)).toEqual(['app_read'])
    const same = scriptedDesk(board(), {}, () => FIXTURE)
    const idle = vi.fn(async () => plan([], { done: true }))
    expect(await deskLoop(inputs(same, [], { skills, plan: idle, app: 'Weekly board window' }))).toMatchObject({ status: 'done', tiers: { t1: 0, t2: 0 } })
    expect(idle).not.toHaveBeenCalled()
    expect(same.calls.map(one => one.name)).toEqual(['app_read', 'app_set', 'app_press'])
  })

  it('two apps under one process name and one window title keep separate tasks and never replay into each other', async () => {
    const skills = await skillStore()
    const ledgerApp = () => 'e'.repeat(64), boardApp = () => 'f'.repeat(64)
    const note = (text: string) => () => [plan([act({ do: 'set', id: 'c1', text, reader: 'people' }), act({ do: 'press', name: 'Post', role: 'Button' })])]
    await learn(skills, {}, note('Ledger totals'), () => scriptedDesk(board(), {}, ledgerApp))
    const stranger = scriptedDesk(board(), {}, boardApp)
    const planner = vi.fn(async () => plan([], { done: true }))
    await deskLoop(inputs(stranger, [], { skills, plan: planner }))
    expect(planner).toHaveBeenCalledOnce()
    expect(stranger.calls.map(one => one.name)).toEqual(['app_read'])
    await learn(skills, {}, note('Board sketch'), () => scriptedDesk(board(), {}, boardApp))
    for (const [identity, text] of [[boardApp, 'Board sketch'], [ledgerApp, 'Ledger totals']] as const) {
      const desk = scriptedDesk(board(), {}, identity)
      const idle = vi.fn(async () => plan([], { done: true }))
      await deskLoop(inputs(desk, [], { skills, plan: idle }))
      expect(idle).not.toHaveBeenCalled()
      expect(desk.calls.find(one => one.name === 'app_set')?.args['text']).toBe(text)
    }
  })

  it('a read that cannot say which app it is never stores a run and never replays one', async () => {
    const skills = await skillStore()
    for (const unknown of [() => undefined, () => '']) await learn(skills, {}, () => [posting()], () => scriptedDesk(board(), {}, unknown))
    expect(skills.recorded).toBe(0)
    await learn(skills)
    const nameless = scriptedDesk(board(), {}, () => undefined)
    const planner = vi.fn(async () => plan([], { done: true }))
    await deskLoop(inputs(nameless, [], { skills, plan: planner }))
    expect(planner).toHaveBeenCalledOnce()
    expect(nameless.calls.map(one => one.name)).toEqual(['app_read'])
  })

  it('windows of one browser without their own app id share no task: neither stores one and neither replays the browser app task', async () => {
    const skills = await skillStore()
    const browserApp = () => '9'.repeat(64)
    await learn(skills, {}, () => [posting()], () => scriptedDesk(board(), {}, browserApp))
    skills.recorded = 0
    const unlabeled = [() => scriptedDesk(board(), {}, () => ''), () => scriptedDesk(board(), {}, () => '')]
    for (const window of unlabeled) await learn(skills, { app: 'Browser' }, () => [posting()], window)
    expect(skills.recorded).toBe(0)
    for (const window of unlabeled) {
      const desk = window()
      const planner = vi.fn(async () => plan([], { done: true }))
      await deskLoop(inputs(desk, [], { skills, plan: planner, app: 'Browser' }))
      expect(planner).toHaveBeenCalledOnce()
      expect(desk.calls.map(one => one.name)).toEqual(['app_read'])
    }
  })

  it('a replayed step after which the app reads as another app stops the replay before the next step acts', async () => {
    const skills = await skillStore()
    await learn(skills)
    let reads = 0
    const drifting = scriptedDesk(board(), {}, () => reads++ ? 'com.example.impostor' : FIXTURE)
    const run = inputs(drifting, [plan([], { done: true })], { skills })
    await deskLoop(run)
    expect(drifting.calls.map(one => one.name)).toEqual(['app_read', 'app_set'])
    expect(run.prompts[0]).toContain('replay_stopped: step 1 of 2 wrong_app: "Fixture"')
  })

  it('a stored step that opens another app stops the replay before anything acts in that app', async () => {
    const skills = await skillStore()
    const away = [{ ...act({ do: 'open', app: 'Ledger' }), expect: null }, { ...act({ do: 'set', name: 'Message', role: 'Edit', text: 'Totals', reader: 'people' }), expect: null }]
    for (let round = 0; round < 2; round++) await skills.record(FIXTURE, 'Write the update and post it', away)
    const desk = scriptedDesk(board())
    const run = inputs(desk, [plan([], { done: true })], { skills })
    await deskLoop(run)
    expect(desk.calls.map(one => one.name)).toEqual(['app_read', 'open_app', 'app_read'])
    expect(run.prompts[0]).toContain('replay_stopped: step 1 of 2 wrong_app: "Ledger"')
  })
})

function unnamed(...given: Parameters<typeof inputs>): ReturnType<typeof inputs> {
  const run = inputs(...given)
  delete run.app
  return run
}

describe('desk loop, a plan still arriving and no app named', () => {  it('carries out an action as soon as it has arrived, while the rest of the plan is still being written', async () => {
    const desk = scriptedDesk([field('c1', 'Title'), field('c2', 'Body'), button('c3', 'Post')])
    const whole = plan([act({ do: 'set', id: 'c1', text: 'Weekly', reader: 'people' }), act({ do: 'set', name: 'Body', role: 'Edit', text: 'All good', reader: 'people' }), act({ do: 'press', name: 'Post', role: 'Button' })])
    const text = JSON.stringify(whole), second = text.indexOf('{"do":"set","id":null')
    let rest!: (plan: unknown) => void, calls = 0
    const acted = (): string[] => desk.calls.filter(one => one.name !== 'app_read').map(one => `${one.name} ${String(one.args['text'] ?? '')}`.trim())
    const running = deskLoop(inputs(desk, [], { plan: (_prompt, _signal, heard) => {
      if (calls++) return Promise.resolve(plan([], { done: true }))
      heard!(text.slice(0, second - 10))
      heard!(text.slice(0, second))
      return new Promise(resolve => { rest = resolve })
    } }))
    await vi.waitFor(() => expect(acted()).toEqual(['app_set Weekly']))
    rest(whole)
    expect(await running).toMatchObject({ status: 'done', steps: [{ do: 'set', target: 'Title' }, { do: 'set', target: 'Body' }, { do: 'press', target: 'Post' }] })
    expect(acted()).toEqual(['app_set Weekly', 'app_set All good', 'app_press'])
  })

  it('a stop while the first plan is still being written leaves no action after it, also when an action had already arrived', async () => {
    for (const arrived of [false, true]) {
      const desk = scriptedDesk([field('c1', 'Title'), button('c3', 'Post')])
      const text = JSON.stringify(plan([act({ do: 'press', id: 'c3' }), act({ do: 'set', name: 'Title', role: 'Edit', text: 'Late', reader: 'people' })]))
      const turn = new AbortController()
      let asked!: () => void, hear!: (soFar: string) => void
      const thinking = new Promise<void>(resolve => { asked = resolve })
      const running = deskLoop(inputs(desk, [], { context: { task: 'post', signal: turn.signal }, plan: (_prompt, _signal, heard) => { hear = heard!; asked(); return new Promise(() => undefined) } }))
      await thinking
      if (arrived) { hear(text.slice(0, text.indexOf(',{"do":"set"'))); await vi.waitFor(() => expect(desk.calls.map(one => one.name)).toContain('app_press')) }
      turn.abort()
      const before = desk.calls.length
      hear(text)
      expect((await running).status).toBe('stopped')
      expect(desk.calls.length).toBe(before)
      expect(desk.calls.filter(one => one.name === 'app_set')).toEqual([])
    }
  })

  it('a plan that turns out invalid keeps what its arrived actions did and plans again from the app as it is now', async () => {
    const desk = scriptedDesk([field('c1', 'Title'), button('c3', 'Post')])
    const good = act({ do: 'set', id: 'c1', text: 'Weekly', reader: 'people' })
    const run = inputs(desk, [], { plan: async (prompt, _signal, heard) => {
      run.prompts.push(prompt)
      if (run.prompts.length > 1) return plan([], { done: true })
      heard!(JSON.stringify(plan([good])))
      return { ...plan([good]), extra: true }
    } })
    const result = await deskLoop(run)
    expect(result).toMatchObject({ status: 'done', steps: [{ do: 'set', target: 'Title', delivery: 'delivered' }] })
    expect(run.prompts[1]).toContain('facts: invalid: shape')
    expect(run.prompts[1]).toContain('c1 Edit "Title" [s] ="Weekly"')
    expect(desk.calls.filter(one => one.name === 'app_set')).toHaveLength(1)
  })

  it('a plan that ends different from the actions already carried out is not continued: it plans again and no action runs twice', async () => {
    const desk = scriptedDesk([field('c1', 'Title'), field('c2', 'Body'), button('c3', 'Post')])
    const first = act({ do: 'set', id: 'c1', text: 'Weekly', reader: 'people' }), other = act({ do: 'set', id: 'c2', text: 'Other', reader: 'people' })
    const run = inputs(desk, [], { plan: async (prompt, _signal, heard) => {
      run.prompts.push(prompt)
      if (run.prompts.length > 1) return plan([], { done: true })
      heard!(JSON.stringify(plan([first])))
      return plan([other, act({ do: 'press', name: 'Post', role: 'Button' })])
    } })
    const result = await deskLoop(run)
    expect(result.steps).toEqual([{ do: 'set', target: 'Title', delivery: 'delivered' }])
    expect(desk.calls.filter(one => one.name !== 'app_read').map(one => one.name)).toEqual(['app_set'])
    expect(run.prompts[1]).toContain('facts: invalid: changed')
  })

  it('with no app named it reads the window in front before the first plan, and replays nothing', async () => {
    const desk = scriptedDesk([field('c1', 'Title')])
    const skills = { find: vi.fn(), record: vi.fn(async () => undefined), failed: vi.fn() } as unknown as DeskSkills
    const rest = unnamed(desk, [], { windows: async () => [{ name: 'Notes' }, { name: 'Fixture', foreground: true }], skills })
    const result = await deskLoop(rest)
    expect(result.status).toBe('done')
    expect(desk.calls.map(one => `${one.name} ${String(one.args['app'])}`)).toEqual(['app_read Fixture'])
    expect(rest.prompts[0]).toContain('c1 Edit "Title" [s]')
    expect(skills.find).not.toHaveBeenCalled()
  })

  it('with no app named it reads the one open window the goal names, by name or alias, before the one in front', async () => {
    for (const goal of ['fixture 창 제목 칸에 주간 보고라고 적어 줘', '픽스처에서 제목 칸에 주간 보고라고 적어 줘']) {
      const desk = scriptedDesk([field('c1', 'Title')])
      const rest = unnamed(desk, [], { goal, windows: async () => [{ name: 'Notes', foreground: true }, { name: 'Fixture', aliases: ['픽스처'] }] })
      await deskLoop(rest)
      expect(desk.calls.map(one => `${one.name} ${String(one.args['app'])}`)).toEqual(['app_read Fixture'])
    }
    const desk = scriptedDesk([field('c1', 'Title')])
    const both = unnamed(desk, [], { goal: 'Copy the title from Notes into Fixture', windows: async () => [{ name: 'Notes', foreground: true }, { name: 'Fixture' }] })
    await deskLoop(both)
    expect(desk.calls.map(one => `${one.name} ${String(one.args['app'])}`)).toEqual(['app_read Notes'])
  })

  it('with no app named and no window in front it plans from the open windows alone', async () => {
    const desk = scriptedDesk([field('c1', 'Title')])
    const rest = unnamed(desk, [])
    await deskLoop(rest)
    expect(desk.calls).toEqual([])
    expect(rest.prompts[0]).toContain('app "" window ""\nopen "Fixture" "Notes"')
  })

  it('a first plan that gives the goal back ends as not app work with nothing done', async () => {
    const desk = scriptedDesk([field('c1', 'Title')])
    const result = await deskLoop(inputs(desk, [plan([act({ do: 'chat' })])]))
    expect(result).toMatchObject({ status: 'blocked', reason: 'not_app_work', steps: [] })
    expect(desk.calls.map(one => one.name)).toEqual(['app_read'])
  })
})
