import { describe, expect, it, vi } from 'vitest'
import { DESK_PLAN_SCHEMA, MEMBER_BLOCKED, MODEL_TIER, type AgentTool, type Engine, type EngineCwd, type EngineJobInput } from 'core'
import { useAppTool } from '../src/main/desk-loop-tool.js'
import { desktopOptIn } from '../src/main/desktop-opt-in.js'
import { restoreOptionalFields, strictSchema } from '../src/main/engine-codex.js'
import { roleMenu } from '../src/main/tool-kit.js'

const snapshot = 'e'.repeat(32)
const observation = { title: 'Fixture', snapshot, controls: [{ id: 'c1', type: 'Edit', name: 'Note', value: '', can: { set: true, press: false }, enabled: true, offscreen: false, focused: true, secret: false }] }
const fake = (name: string, calls: string[]): AgentTool => ({ name, description: name, argsSchema: {}, effect: 'act', acts: name !== 'app_read', run: async () => { calls.push(name); return name === 'app_read' ? `Fixture [window:7:0] — snapshot ${snapshot} (person elsewhere)` : JSON.stringify({ landed: true, appNow: `Fixture — snapshot ${snapshot}` }) } })
const planner = (plans: unknown[], jobs: EngineJobInput[]): Engine => ({ id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), async *run(job) { jobs.push(job); yield { type: 'result', text: JSON.stringify(plans.shift() ?? { say: null, actions: [], need_vision: false, done: true }) } } })

function scene(enabled: boolean) {
  const calls: string[] = [], jobs: EngineJobInput[] = []
  const consent = { on: enabled, asked: 0 }
  const wrapped = desktopOptIn(['app_read', 'app_set', 'app_press'].map(name => fake(name, calls)), { enabled: async () => consent.on, enable: async () => { consent.on = true }, ask: async () => { consent.asked++; return 'approve' } }, { volume: vi.fn(), permissionState: vi.fn() })
  const plans = [{ say: null, actions: [{ do: 'set', id: 'c1', name: null, role: null, text: 'buy milk', reader: 'app', key: null, app: null }], need_vision: false, done: false }]
  const tool = useAppTool({ tools: wrapped, engine: planner(plans, jobs), workdir: '/w' as EngineCwd, observation: one => one === snapshot ? observation : undefined, windows: async () => ['Fixture'], said: () => new Promise(() => undefined) })
  return { tool, calls, jobs, consent }
}

describe('use_app', () => {
  it('returns facts only: a status, the steps, the view and the tiers, with no sentence for the person', async () => {
    const { tool, calls, jobs } = scene(true)
    const text = await tool.run({ app: 'Fixture', goal: 'Put buy milk in the note' }, { task: 'note' })
    const result = JSON.parse(text) as Record<string, unknown>
    expect(Object.keys(result).sort()).toEqual(['screen', 'status', 'steps', 'tiers'])
    expect(result).toMatchObject({ status: 'done', steps: [{ do: 'set', target: 'Note', delivery: 'delivered' }], tiers: { t0: 1, t1: 2, t2: 0 } })
    expect(text).not.toMatch(/[가-힣]/)
    expect(calls).toEqual(['app_read', 'app_set'])
    expect(jobs.map(job => [job.tier, job.jsonSchema])).toEqual([[MODEL_TIER.hands, DESK_PLAN_SCHEMA], [MODEL_TIER.hands, DESK_PLAN_SCHEMA]])
  })

  it('asks for app control once, through the wrapped tools, when it is off', async () => {
    const { tool, consent } = scene(false)
    await tool.run({ app: 'Fixture', goal: 'Put buy milk in the note' }, { task: 'note' })
    expect(consent).toEqual({ on: true, asked: 1 })
  })

  it('refuses arguments off its schema without starting', async () => {
    const { tool, calls, jobs } = scene(true)
    expect(await tool.run({ goal: '' }, { task: 't' })).toBe('use_app takes goal and an optional app name.')
    expect(await tool.run({ goal: 'x', window: 'y' }, { task: 't' })).toBe('use_app takes goal and an optional app name.')
    expect([calls, jobs]).toEqual([[], []])
  })

  it('the plan schema goes to Codex strict mode unchanged and comes back unchanged', () => {
    expect(strictSchema(DESK_PLAN_SCHEMA)).toEqual(DESK_PLAN_SCHEMA)
    const answer = { say: null, actions: [{ do: 'press', id: 'c1', name: null, role: null, text: null, reader: null, key: null, app: null }], need_vision: false, done: false }
    expect(restoreOptionalFields(answer, DESK_PLAN_SCHEMA)).toEqual(answer)
  })

  it('is on the lead\'s chat menu and on no teammate menu', () => {
    const { tool } = scene(true)
    expect(roleMenu([tool], 'lead').map(one => one.name)).toEqual(['use_app'])
    expect(roleMenu([tool], 'teammate')).toEqual([])
    expect(MEMBER_BLOCKED.test('use_app')).toBe(true)
  })
})
