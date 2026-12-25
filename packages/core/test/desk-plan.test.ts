import { describe, expect, it } from 'vitest'
import { DESK_PLAN_PREFIX, DESK_PLAN_SCHEMA, deskPlanPrompt, parseDeskPlan, plannedSoFar, type DeskAction } from '../src/desk-plan.js'
import { compactView, type DeskView } from '../src/desk-view.js'
import { MODEL_TIER } from '../src/prompt.js'

const view: DeskView = compactView({ title: 'Mail', snapshot: 'd'.repeat(32), controls: [
  { id: 'c4', type: 'Edit', name: 'Subject', value: '', can: { set: true, press: false }, enabled: true, offscreen: false, focused: true, secret: false },
  { id: 'c9', type: 'Button', name: 'Send', can: { set: false, press: true }, enabled: true, offscreen: false, focused: false, secret: false },
] }, 'Mail', ['Mail', 'Notes'])
const act = (over: Partial<DeskAction>): DeskAction => ({ do: 'wait', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, ...over })
const plan = (actions: DeskAction[], over: Record<string, unknown> = {}): Record<string, unknown> => ({ say: null, actions, vision: false, done: false, ...over })
const invalid = (raw: unknown): string | undefined => { const out = parseDeskPlan(raw, view); return 'invalid' in out ? out.invalid : undefined }

describe('desk plan', () => {
  it('accepts a batch that targets by id first and by name and role after', () => {
    const actions = [act({ do: 'set', id: 'c4', text: 'Quarterly numbers', reader: 'people' }), act({ do: 'press', name: 'Send', role: 'Button' })]
    expect(parseDeskPlan(plan(actions), view)).toEqual({ plan: plan(actions) })
  })

  it('checks the fields each action needs', () => {
    expect(invalid(plan([act({ do: 'press' })]))).toBe('fields_press')
    expect(invalid(plan([act({ do: 'set', id: 'c4', text: 'x' })]))).toBe('fields_set')
    expect(invalid(plan([act({ do: 'key' })]))).toBe('fields_key')
    expect(invalid(plan([act({ do: 'scroll', id: 'c4', key: 'Enter' })]))).toBe('fields_scroll')
    expect(invalid(plan([act({ do: 'open' })]))).toBe('fields_open')
    expect(invalid(plan([act({ do: 'find' })]))).toBe('fields_find')
    expect(invalid(plan([act({ do: 'key', key: 'Tab' }), act({ do: 'wait' }), act({ do: 'open', app: 'Notes' }), act({ do: 'find', text: 'Inbox' }), act({ do: 'scroll', name: 'Subject', role: 'Edit', key: 'ArrowDown' })]))).toBeUndefined()
  })

  it('takes an id alone only on the first action, and only one in the view; a later action that also gives name and role is taken by those', () => {
    expect(invalid(plan([act({ do: 'press', id: 'c9' }), act({ do: 'press', id: 'c4' })]))).toBe('id_after_first')
    expect(invalid(plan([act({ do: 'press', id: 'c9' }), act({ do: 'press', id: 'c4', name: 'Subject' })]))).toBe('id_after_first')
    expect(invalid(plan([act({ do: 'set', id: 'c4', name: 'Subject', role: 'Edit', text: 'Rye flour', reader: 'app' }), act({ do: 'press', id: 'c9', name: 'Send', role: 'Button' })]))).toBeUndefined()
    expect(invalid(plan([act({ do: 'press', id: 'c77' })]))).toBe('unknown_id')
  })

  it('refuses an empty plan that neither ends, asks nor needs a picture', () => {
    expect(invalid(plan([]))).toBe('empty')
    expect(invalid(plan([], { done: true }))).toBeUndefined()
    expect(invalid(plan([], { vision: true }))).toBeUndefined()
    expect(invalid(plan([], { say: 'Which Kim do you mean?' }))).toBeUndefined()
  })

  it('keeps say and done next to actions for the loop to decide', () => {
    const actions = [act({ do: 'press', id: 'c9' })]
    expect(parseDeskPlan(plan(actions, { say: 'Sending now', done: true }), view)).toEqual({ plan: plan(actions, { say: 'Sending now', done: true }) })
  })

  it('refuses anything off the schema without repairing it', () => {
    expect(invalid('{"say":null}')).toBe('shape')
    expect(invalid({ ...plan([]), extra: 1 })).toBe('shape')
    expect(invalid(plan([{ ...act({}), do: 'click' } as unknown as DeskAction]))).toBe('shape')
    expect(invalid(plan([{ ...act({ do: 'press' }), id: 'button-1' }]))).toBe('shape')
    expect(invalid(plan(Array.from({ length: 7 }, () => act({}))))).toBe('shape')
    expect(invalid(plan([], { say: 's'.repeat(61) }))).toBe('shape')
  })

  it('has every key required at every level, so strict mode needs no rewrite on either vendor', () => {
    expect([...DESK_PLAN_SCHEMA.required].sort()).toEqual(Object.keys(DESK_PLAN_SCHEMA.properties).sort())
    expect([...DESK_PLAN_SCHEMA.properties.actions.items.required].sort()).toEqual(Object.keys(DESK_PLAN_SCHEMA.properties.actions.items.properties).sort())
    expect(JSON.stringify(DESK_PLAN_SCHEMA)).not.toMatch(/oneOf|anyOf|allOf|\$ref/)
  })

  it('sends the same prefix bytes every call, with the goal and the view after it', () => {
    const one = deskPlanPrompt({ goal: 'Mail the numbers to Dana', recent: [], facts: [], view })
    const two = deskPlanPrompt({ goal: 'Open my notes', recent: [{ do: 'open', target: 'Notes', delivery: 'delivered' }], facts: ['target_missing: "Inbox"'], view })
    expect(one.startsWith(`${DESK_PLAN_PREFIX}\n\ngoal: Mail the numbers to Dana\n`)).toBe(true)
    expect(two.startsWith(`${DESK_PLAN_PREFIX}\n\ngoal: Open my notes\nrecent: open Notes delivered\nfacts: target_missing: "Inbox"\napp "Mail"`)).toBe(true)
    expect(one).toContain('open "Notes"\nc4 Edit "Subject" [s] [focused]\nc9 Button "Send" [p]')
    expect(DESK_PLAN_PREFIX.length).toBeLessThan(1900)
    expect(DESK_PLAN_PREFIX).not.toMatch(/[가-힣]/)
  })

  it('reads the actions that have fully arrived from a plan still being written, and nothing from one cut inside an action', () => {
    const first = act({ do: 'set', id: 'c4', text: 'Braces } ] and a quote \\" inside', reader: 'people' }), second = act({ do: 'press', name: 'Send', role: 'Button' })
    const whole = JSON.stringify(plan([first, second]))
    const cut = whole.indexOf(JSON.stringify(second))
    expect(plannedSoFar(whole.slice(0, cut - 5), view)).toEqual([])
    expect(plannedSoFar(whole.slice(0, cut), view)).toEqual([first])
    expect(plannedSoFar(whole.slice(0, cut + 20), view)).toEqual([first])
    expect(plannedSoFar(whole, view)).toEqual([first, second])
    expect(plannedSoFar(`Here is the plan: ${whole}`, view)).toEqual([first, second])
    expect(plannedSoFar(`${whole}${whole}`, view)).toEqual([first, second])
    expect(plannedSoFar(`${whole.slice(0, cut + 20)}${whole}`, view)).toEqual([first])
  })

  it('stops reading a plan in flight at the first action the whole plan would be refused for', () => {
    const ok = act({ do: 'press', name: 'Send', role: 'Button' })
    const text = (actions: unknown[]): string => JSON.stringify(plan(actions as DeskAction[]))
    expect(plannedSoFar(text([act({ do: 'press', id: 'c77' }), ok]), view)).toEqual([])
    expect(plannedSoFar(text([ok, act({ do: 'press', id: 'c9' }), ok]), view)).toEqual([ok])
    expect(plannedSoFar(text([ok, { ...ok, extra: 1 }, ok]), view)).toEqual([ok])
    expect(plannedSoFar(text([ok, act({ do: 'set', name: 'Subject', role: 'Edit' })]), view)).toEqual([ok])
    expect(plannedSoFar(text(Array.from({ length: 8 }, () => ok)), view)).toHaveLength(6)
  })

  it('asks for the actions before anything else, so the first one arrives first', () => {
    expect(Object.keys(DESK_PLAN_SCHEMA.properties)[0]).toBe('actions')
    expect(DESK_PLAN_SCHEMA.required[0]).toBe('actions')
  })

  it('takes chat as the one action that gives the goal back', () => {
    expect(invalid(plan([act({ do: 'chat' })]))).toBeUndefined()
    expect(plannedSoFar(JSON.stringify(plan([act({ do: 'chat' })])), view)).toEqual([act({ do: 'chat' })])
    expect(DESK_PLAN_PREFIX).toContain('return the one action chat')
  })

  it('plans on the small tier', () => {
    expect(MODEL_TIER.hands).toBe('small')
  })
})
