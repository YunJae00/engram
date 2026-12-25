import { describe, expect, it, vi } from 'vitest'
import { DESK_LOOK_RULES, DESK_PLAN_SCHEMA, MEMBER_BLOCKED, MODEL_TIER, type AgentTool, type DeskSkills, type Engine, type EngineCwd, type EngineJobInput, type ToolSessionJob } from 'core'
import { DESK_LOOK_CALLS } from '../src/main/desk-loop.js'
import { startedNothing, useAppTool } from '../src/main/desk-loop-tool.js'
import { handsPlan } from '../src/main/hands-model.js'
import { desktopOptIn } from '../src/main/desktop-opt-in.js'
import { gateModelCalls } from '../src/main/model-call-gate.js'
import { withModelCallContext } from '../src/main/model-call-metrics.js'
import { restoreOptionalFields, strictSchema } from '../src/main/engine-codex.js'
import { roleMenu } from '../src/main/tool-kit.js'

const snapshot = 'e'.repeat(32)
const observation = { title: 'Fixture', snapshot, controls: [{ id: 'c1', type: 'Edit', name: 'Note', value: '', can: { set: true, press: false }, enabled: true, offscreen: false, focused: true, secret: false }] }
const fake = (name: string, calls: string[]): AgentTool => ({ name, description: name, argsSchema: {}, effect: 'act', acts: name !== 'app_read', run: async () => { calls.push(name); return name === 'app_read' ? `Fixture [window:7:0] — snapshot ${snapshot} (person elsewhere)` : JSON.stringify({ landed: true, appNow: `Fixture — snapshot ${snapshot}` }) } })
const planner = (plans: unknown[], jobs: EngineJobInput[]): Engine => ({ id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), async *run(job) { jobs.push(job); yield { type: 'result', text: JSON.stringify(plans.shift() ?? { say: null, actions: [], vision: false, done: true }) } } })

const noSkills: DeskSkills = { find: async () => undefined, record: async () => undefined, failed: async () => undefined }

function scene(helper = true, gate: (engine: Engine) => Engine = engine => engine, own: Parameters<typeof handsPlan>[2] = () => null, fetchImpl?: typeof fetch, readable?: boolean) {
  const calls: string[] = [], jobs: EngineJobInput[] = [], ended: unknown[] = []
  const consent = { asked: 0 }
  const wrapped = desktopOptIn(['app_read', 'app_set', 'app_press'].map(name => fake(name, calls)), { ask: async () => { consent.asked++; return 'approve' } }, { volume: vi.fn(), permissionState: vi.fn() })
  const plans = [{ say: null, actions: [{ do: 'set', id: 'c1', name: null, role: null, text: 'buy milk', reader: 'app', key: null, app: null }], vision: false, done: false }]
  const engine = gate(planner(plans, jobs))
  const tool = useAppTool({ channel: 'bot-lead', tools: wrapped, engine, available: () => helper, plan: handsPlan(engine, '/w' as EngineCwd, own, fetchImpl), workdir: '/w' as EngineCwd, observation: one => one === snapshot ? observation : undefined, windows: async () => [{ name: 'Fixture', ...readable === undefined ? {} : { foreground: true } }], ...readable === undefined ? {} : { readable: async () => readable }, said: () => new Promise(() => undefined), sound: () => new Promise(() => undefined), step: () => undefined, skills: noSkills, ended: result => ended.push(result) })
  return { tool, calls, jobs, consent, ended, engine }
}

type Sent = { model: unknown; thinking: unknown; reasoning: unknown; input: unknown; output_config: { format: { type: string } }; text: { format: { type: string } }; messages: { content: unknown }[] }

describe('use_app', () => {
  it('plans inside the lead\'s tool call as part of the lead\'s task: the vendor engine does not hold the plan back as background work until that task ends', async () => {
    const { tool, jobs, engine } = scene(true, gateModelCalls)
    let called = (): void => undefined
    const ran = new Promise<void>(resolve => { called = resolve }).then(() => tool.run({ app: 'Fixture', goal: 'Put oat milk in the note' }, { task: 'note' }))
    const text = await withModelCallContext({ channel: 'bot-lead', task: 't1', purpose: 'task' }, async () => {
      for await (const event of engine.run({ prompt: 'lead turn', workdir: '/w' as EngineCwd })) void event
      called()
      return ran
    })
    expect((JSON.parse(text) as { status: string }).status).toBe('done')
    expect(jobs.map(job => job.prompt === 'lead turn')).toEqual([true, false])
  })

  it('returns facts only: a status, the steps, the view and the tiers, with no sentence for the person', async () => {
    const { tool, calls, jobs, ended } = scene()
    const text = await tool.run({ app: 'Fixture', goal: 'Put buy milk in the note' }, { task: 'note' })
    const result = JSON.parse(text) as Record<string, unknown>
    expect(ended).toEqual([result])
    expect(Object.keys(result).sort()).toEqual(['screen', 'status', 'steps', 'tiers'])
    expect(result).toMatchObject({ status: 'done', steps: [{ do: 'set', target: 'Note', delivery: 'delivered' }], tiers: { t0: 1, t1: 2, t2: 0 } })
    expect(text).not.toMatch(/[가-힣]/)
    expect(calls).toEqual(['app_read', 'app_set'])
    expect(jobs.map(job => [job.tier, job.jsonSchema])).toEqual([[MODEL_TIER.hands, DESK_PLAN_SCHEMA], [MODEL_TIER.hands, DESK_PLAN_SCHEMA]])
  })

  it('raises no card to turn app control on: the request is the opt-in', async () => {
    const { tool, consent, calls } = scene()
    await tool.run({ app: 'Fixture', goal: 'Put buy milk in the note' }, { task: 'note' })
    expect(consent).toEqual({ asked: 0 })
    expect(calls).toEqual(['app_read', 'app_set'])
  })

  it('without the helper it stays on the menu and returns the missing-helper fact: nothing is read, planned or stored', async () => {
    const { tool, calls, jobs, ended } = scene(false)
    expect(roleMenu([tool], 'lead').map(one => one.name)).toEqual(['use_app'])
    const text = await tool.run({ app: 'Fixture', goal: 'Put rye bread in the note' }, { task: 'note' })
    expect(JSON.parse(text)).toEqual({ status: 'blocked', reason: 'helper_missing', delivery: 'not_delivered' })
    expect(text).not.toMatch(/[가-힣]/)
    expect([calls, jobs, ended]).toEqual([[], [], []])
  })

  it.each([
    ['claude', 'https://plan.example/v1/messages', (body: Sent) => [body['model'], body['thinking'], body['output_config'].format.type, body['messages'][0]!.content], (text: string) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] })],
    ['codex', 'https://plan.example/responses', (body: Sent) => [body['model'], body['reasoning'], body['text'].format.type, body['input']], (text: string) => ({ status: 'completed', output: [{ content: [{ type: 'output_text', text }] }] })],
  ] as const)('plans through the stored connection when one is set (%s wire), with the same schema and no call to the signed-in vendor', async (wire, url, shape, reply) => {
    const asked: { url: string; headers: Record<string, string>; body: Sent }[] = []
    const plan = { say: null, actions: [{ do: 'set', id: 'c1', name: null, role: null, text: 'rye bread', reader: 'app', key: null, app: null }], vision: false, done: false }
    const replies = [plan, { say: null, actions: [], vision: false, done: true }]
    const fetchImpl = (async (address: string, init: RequestInit) => {
      asked.push({ url: address, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) as Sent })
      return new Response(JSON.stringify(reply(JSON.stringify(replies.shift()))))
    }) as unknown as typeof fetch
    const { tool, jobs, calls } = scene(true, engine => engine, () => ({ wire, baseUrl: 'https://plan.example', key: 'sk-plan-1234', model: 'own-planner' }), fetchImpl)
    const result = JSON.parse(await tool.run({ app: 'Fixture', goal: 'Put rye bread in the note' }, { task: 'note' })) as { status: string }
    expect(result.status).toBe('done')
    expect(jobs).toEqual([])
    expect(calls).toEqual(['app_read', 'app_set'])
    expect(asked.map(one => one.url)).toEqual([url, url])
    expect(asked[0]!.headers['authorization']).toBe('Bearer sk-plan-1234')
    const [model, thinking, format, prompt] = shape(asked[0]!.body)
    expect(model).toBe('own-planner')
    expect(thinking).toEqual(wire === 'claude' ? { type: 'disabled' } : { effort: 'low' })
    expect(format).toBe('json_schema')
    expect(prompt).toContain('Put rye bread in the note')
    const schema = wire === 'claude' ? asked[0]!.body['output_config'].format.schema : asked[0]!.body['text'].format.schema
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys((DESK_PLAN_SCHEMA as { properties: object }).properties).sort())
  })

  it('a stored connection that fails ends the run as a fact; it never falls back to the signed-in vendor', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ error: { message: 'bad key sk-plan-1234' } }), { status: 401 })) as unknown as typeof fetch
    const { tool, jobs } = scene(true, engine => engine, () => ({ wire: 'claude', baseUrl: 'https://plan.example', key: 'sk-plan-1234', model: 'own-planner' }), fetchImpl)
    const text = await tool.run({ app: 'Fixture', goal: 'Put rye bread in the note' }, { task: 'note' }).catch((error: unknown) => String(error))
    expect(jobs).toEqual([])
    expect(text).not.toContain('sk-plan-1234')
  })

  it('with no app named it reads the window in front before the first plan, and not while an app permission is off', async () => {
    const on = scene(true, undefined, undefined, undefined, true)
    await on.tool.run({ goal: 'Add milk to the list' }, { task: 'Add milk to the list' })
    expect(on.calls[0]).toBe('app_read')
    expect(on.jobs[0]!.prompt).toContain('app "Fixture"')
    const off = scene(true, undefined, undefined, undefined, false)
    await off.tool.run({ goal: 'Add milk to the list' }, { task: 'Add milk to the list' })
    expect(off.calls).not.toContain('app_read')
    expect(off.jobs[0]!.prompt).toContain('app "" window ""\nopen "Fixture"')
  })

  it('a run started nothing when it ended blocked before any step, whatever the reason, or was refused outright', () => {
    const result = (over: object): string => JSON.stringify({ status: 'blocked', steps: [], screen: 'status: done', tiers: { t0: 0, t1: 1, t2: 0, ms: 9 }, ...over })
    expect(startedNothing(result({ reason: 'not_app_work' }))).toBe(true)
    expect(startedNothing(result({ reason: 'helper_missing' }))).toBe(true)
    expect(startedNothing(result({ reason: 'The planning model returned nothing.' }))).toBe(true)
    expect(startedNothing('use_app takes goal and an optional app name.')).toBe(true)
    expect(startedNothing(result({ reason: 'not_app_work', steps: [{ do: 'set', target: 'List', delivery: 'delivered' }] }))).toBe(false)
    expect(startedNothing(result({ status: 'done' }))).toBe(false)
    expect(startedNothing(result({ status: 'needs_person', question: 'Which list?' }))).toBe(false)
    expect(startedNothing(result({ status: 'interrupted' }))).toBe(false)
  })

  it('refuses arguments off its schema without starting', async () => {
    const { tool, calls, jobs } = scene()
    expect(await tool.run({ goal: '' }, { task: 't' })).toBe('use_app takes goal and an optional app name.')
    expect(await tool.run({ goal: 'x', window: 'y' }, { task: 't' })).toBe('use_app takes goal and an optional app name.')
    expect([calls, jobs]).toEqual([[], []])
  })

  it('the plan schema goes to Codex strict mode unchanged and comes back unchanged', () => {
    expect(strictSchema(DESK_PLAN_SCHEMA)).toEqual(DESK_PLAN_SCHEMA)
    const answer = { say: null, actions: [{ do: 'press', id: 'c1', name: null, role: null, text: null, reader: null, key: null, app: null }], vision: false, done: false }
    expect(restoreOptionalFields(answer, DESK_PLAN_SCHEMA)).toEqual(answer)
  })

  it('is on the lead\'s chat menu and on no teammate menu', () => {
    const { tool } = scene()
    expect(roleMenu([tool], 'lead').map(one => one.name)).toEqual(['use_app'])
    expect(roleMenu([tool], 'teammate')).toEqual([])
    expect(MEMBER_BLOCKED.test('use_app')).toBe(true)
  })

  it('escalates to one big-tier picture session with only the picture and the click, on a model that sees', async () => {
    const calls: string[] = [], jobs: EngineJobInput[] = [], sessions: ToolSessionJob[] = []
    const bare = { title: 'Canvas', snapshot, controls: [] }
    const tools = ['app_read', 'app_set', 'app_press', 'look_desktop', 'desktop_action'].map(name => fake(name, calls))
    const done = { say: null, actions: [], vision: false, done: true }
    const seeing: Engine = { ...planner([], jobs), vision: true, runTools: async job => { sessions.push(job); return { answer: `Done.\n${JSON.stringify(done)}` } } }
    const tool = useAppTool({ channel: 'bot-lead', tools, engine: seeing, available: () => true, plan: handsPlan(seeing, '/w' as EngineCwd, () => null), workdir: '/w' as EngineCwd, observation: one => one === snapshot ? bare : undefined, windows: async () => [{ name: 'Canvas' }], said: () => new Promise(() => undefined), sound: () => new Promise(() => undefined), step: () => undefined, skills: noSkills, ended: () => undefined })
    const result = JSON.parse(await tool.run({ app: 'Canvas', goal: 'Circle the tallest bar' }, { task: 'chart' })) as Record<string, unknown>
    expect(result).toMatchObject({ status: 'done', tiers: { t1: 0, t2: 1 } })
    expect(jobs).toEqual([])
    expect(sessions.map(job => ({ tier: job.tier, maxCalls: job.maxCalls, system: job.system, tools: job.tools.map(one => one.name) }))).toEqual([{ tier: MODEL_TIER.build, maxCalls: DESK_LOOK_CALLS, system: DESK_LOOK_RULES, tools: ['look_desktop', 'desktop_action'] }])
    expect(sessions[0]!.prompt).toContain('goal: Circle the tallest bar')
    const blind: Engine = { ...planner([{ say: null, actions: [], vision: true, done: false }], jobs), runTools: async job => { sessions.push(job); return { answer: '' } } }
    const plain = useAppTool({ channel: 'bot-lead', tools, engine: blind, available: () => true, plan: handsPlan(blind, '/w' as EngineCwd, () => null), workdir: '/w' as EngineCwd, observation: one => one === snapshot ? bare : undefined, windows: async () => [{ name: 'Canvas' }], said: () => new Promise(() => undefined), sound: () => new Promise(() => undefined), step: () => undefined, skills: noSkills, ended: () => undefined })
    expect(JSON.parse(await plain.run({ app: 'Canvas', goal: 'Circle the tallest bar' }, { task: 'chart' }))).toMatchObject({ status: 'blocked', reason: 'needs_vision' })
    expect(sessions).toHaveLength(1)
  })
})
