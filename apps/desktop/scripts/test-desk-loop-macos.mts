import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { quietDesktopTools, type DeskAction, type DeskObservation } from 'core'
import { deskLoop } from '../src/main/desk-loop.js'
import { formatPress, formatScan, formatSet } from '../src/main/desktop-quiet-format.js'
import type { QuietObservationDto } from '../src/shared/desktop.js'

if (process.platform !== 'darwin') throw new Error('The macOS desk loop check runs on a Mac with Accessibility granted')
const desktop = fileURLToPath(new URL('..', import.meta.url))
const output = join(desktop, '../../tmp/desk-loop-macos')
mkdirSync(output, { recursive: true })
const fixturePath = join(output, 'Fixture')
execFileSync('xcrun', ['swiftc', '-O', '-parse-as-library', join(desktop, 'native/macos-test/Fixture.swift'), '-o', fixturePath], { stdio: 'inherit' })
const fixture = spawn(fixturePath, [], { stdio: ['ignore', 'pipe', 'inherit'] })
const fixtureLines: string[] = []
const firstLine = new Promise<string>(resolve => readline.createInterface({ input: fixture.stdout }).on('line', line => { fixtureLines.push(line); if (fixtureLines.length === 1) resolve(line) }))
await firstLine
const helper = spawn(join(desktop, 'native-bin/desktop/EngramDesktop'), ['--owner-pid', String(process.pid)], { stdio: ['pipe', 'pipe', 'inherit'] })
const waiting = new Map<number, (message: { result?: unknown; error?: string }) => void>()
let sequence = 0
const ready = new Promise<void>(resolve => readline.createInterface({ input: helper.stdout }).on('line', line => {
  const message = JSON.parse(line) as { id?: number; type?: string; result?: unknown; error?: string }
  if (message.type === 'ready') resolve()
  else if (message.id !== undefined) { waiting.get(message.id)?.(message); waiting.delete(message.id) }
}))
const request = async <T>(method: string, args: Record<string, unknown> = {}): Promise<T> => {
  const message = await new Promise<{ result?: unknown; error?: string }>(resolve => { const id = ++sequence; waiting.set(id, resolve); helper.stdin.write(`${JSON.stringify({ id, method, ...args, expiresAt: Date.now() + 30000 })}\n`) })
  if (message.error) throw new Error(message.error)
  return message.result as T
}
const finish = (code: number): never => { helper.kill(); fixture.kill(); process.exit(code) }
try {
  await ready
  await new Promise(resolve => setTimeout(resolve, 1500))
  const target = (await request<{ windows: { window: string; pid: number }[] }>('listWindows')).windows.find(one => one.pid === fixture.pid)
  assert.ok(target, 'fixture window is listed')
  const issued = new Map<string, QuietObservationDto>()
  const scan = async (): Promise<string> => { const view = await request<QuietObservationDto>('quietScan', { window: target.window, pid: target.pid }); issued.set(view.snapshot, view); return formatScan(view, undefined) }
  const stop = new AbortController()
  let armed = false
  const tools = quietDesktopTools({
    scan: () => scan(),
    set: async (_app, snapshot, control, text, expected) => { const landed = formatSet(await request('quietSet', { ...target, snapshot, control, text, ...expected === undefined ? {} : { expected } }), text); if (armed) stop.abort(); return JSON.stringify({ ...JSON.parse(landed) as object, appNow: await scan() }) },
    press: async (_app, snapshot, control) => JSON.stringify({ ...JSON.parse(formatPress(await request('quietPress', { ...target, snapshot, control }))) as object, appNow: await scan() }),
    text: async () => '{}',
  })
  const act = (over: Partial<DeskAction>): DeskAction => ({ do: 'wait', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, ...over })
  const run = (plan: () => unknown, signal?: AbortSignal) => deskLoop({
    goal: 'type into the field and press the button', app: 'Fixture', tools, context: { task: 'desk loop check', ...signal ? { signal } : {} },
    observation: snapshot => issued.get(snapshot) as DeskObservation | undefined, windows: async () => [{ name: 'Fixture' }], said: () => new Promise(() => undefined), sound: () => new Promise(() => undefined), step: () => undefined,
    plan: async () => plan(),
  })
  const field = (): string => [...issued.values()].at(-1)?.controls.find(one => one.name === 'Fixture message')?.id ?? 'c0'
  let plans = 0
  const batch = () => plans++ ? { say: null, actions: [], vision: false, done: true } : { say: null, actions: [act({ do: 'set', id: field(), text: 'desk loop typed', reader: 'app' }), act({ do: 'press', name: 'Fixture send', role: 'AXButton' })], vision: false, done: false }
  const started = performance.now()
  const done = await run(batch)
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(done.status, 'done', JSON.stringify(done))
  assert.deepEqual(done.steps.map(step => [step.do, step.delivery]), [['set', 'delivered'], ['press', 'delivered']])
  assert.match(done.screen, /"Fixture message" \[s\] ="desk loop typed"/)
  assert.equal(fixtureLines.filter(line => line === 'pressed').length, 1, 'the button got exactly one press')
  const batchMs = Math.round(performance.now() - started)
  armed = true
  plans = 0
  const stopped = await run(batch, stop.signal)
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(stopped.status, 'stopped')
  assert.deepEqual(stopped.steps.map(step => step.do), ['set'])
  assert.equal(fixtureLines.filter(line => line === 'pressed').length, 1, 'a stop after the first action leaves the press undone')
  console.log(JSON.stringify({ deskLoopMacos: 'passed', batchMs, done: done.tiers, stopped: stopped.steps }))
  finish(0)
} catch (error) {
  console.error(error)
  finish(1)
}
