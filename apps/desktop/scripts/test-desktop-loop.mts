import assert from 'node:assert/strict'
import { quietDesktopTools, type DeskAction, type DeskObservation } from 'core'
import { deskLoop } from '../src/main/desk-loop.js'
import { formatPress, formatScan, formatSet } from '../src/main/desktop-quiet-format.js'
import type { QuietObservationDto, QuietPressResultDto, QuietSetResultDto, QuietStateDto } from '../src/shared/desktop.js'

interface Channel { ready: Promise<unknown>; request<T>(method: string, args?: Record<string, unknown>): Promise<T> }
interface FixtureState { text: string; clicks: number }
type Until = <T>(read: () => Promise<T>, predicate: (state: T) => boolean, label: string, timeoutMs?: number) => Promise<T>

export async function testDesktopLoop(helper: Channel, fixture: Channel, target: { window: string; pid: number }, until: Until) {
  await helper.ready
  await helper.request('inspectWindow', { window: target.window, pid: 0 })
  const issued = new Map<string, QuietObservationDto>()
  const scan = async (): Promise<string> => { const view = await helper.request<QuietObservationDto>('quietScan', target); issued.set(view.snapshot, view); return formatScan(view, undefined) }
  const quiet = async (): Promise<void> => { await fixture.request('away'); await until(() => helper.request<QuietStateDto>('quietState', target), state => state.idleMs >= 4000, 'Owned input did not settle') }
  let stop = new AbortController()
  let armed = false
  const tools = quietDesktopTools({
    scan: () => scan(),
    set: async (_app, snapshot, control, text, expected) => {
      const landed = formatSet(await helper.request<QuietSetResultDto>('quietSet', { ...target, snapshot, control, text, ...expected === undefined ? {} : { expected } }), text)
      if (armed) stop.abort()
      return JSON.stringify({ ...JSON.parse(landed) as object, appNow: await scan() })
    },
    press: async (_app, snapshot, control) => JSON.stringify({ ...JSON.parse(formatPress(await helper.request<QuietPressResultDto>('quietPress', { ...target, snapshot, control }))) as object, appNow: await scan() }),
    text: async () => '{}',
  })
  const act = (over: Partial<DeskAction>): DeskAction => ({ do: 'wait', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, ...over })
  const control = (name: string) => [...issued.values()].at(-1)?.controls.find(one => one.name === name)
  let plans = 0
  const batch = () => plans++ ? { say: null, actions: [], vision: false, done: true }
    : { say: null, actions: [act({ do: 'set', id: control('Worker input')?.id ?? 'c0', text: 'desk loop typed', reader: 'app' }), act({ do: 'press', name: 'Count click', role: control('Count click')?.type ?? 'Button' })], vision: false, done: false }
  const run = () => deskLoop({
    goal: 'type into the field and press the button', app: 'Desktop input fixture', tools, context: { task: 'desk loop check', signal: stop.signal },
    observation: snapshot => issued.get(snapshot) as DeskObservation | undefined, windows: async () => [{ name: 'Desktop input fixture' }], said: () => new Promise(() => undefined), sound: () => new Promise(() => undefined), step: () => undefined,
    plan: async () => batch(),
  })

  await fixture.request('quietReset')
  await quiet()
  const started = performance.now()
  const done = await run()
  const batchMs = Math.round(performance.now() - started)
  assert.equal(done.status, 'done', JSON.stringify(done))
  assert.deepEqual(done.steps.map(step => [step.do, step.delivery]), [['set', 'delivered'], ['press', 'delivered']])
  const after = await until(() => fixture.request<FixtureState>('state'), state => state.clicks === 1, 'The loop press did not reach the button')
  assert.equal(after.text, 'desk loop typed')

  await fixture.request('quietReset')
  await quiet()
  stop = new AbortController()
  armed = true
  plans = 0
  const stopped = await run()
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(stopped.status, 'stopped')
  assert.deepEqual(stopped.steps.map(step => step.do), ['set'])
  const left = await fixture.request<FixtureState>('state')
  assert.equal(left.text, 'desk loop typed')
  assert.equal(left.clicks, 0, 'A stop after the first action leaves the press undone')
  await fixture.request('quietReset')
  return { batchMs, done: done.tiers, stopped: stopped.steps }
}
