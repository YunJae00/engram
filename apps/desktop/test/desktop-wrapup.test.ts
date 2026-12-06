import { mockedDesk } from './desk-mocks.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopObservationDto } from '../src/shared/desktop.js'

const fake = vi.hoisted(() => ({
  binding: { lane: 'bot-one', source: 'window:42:0', name: 'ChatGPT', window: '42', pid: 55, readable: true, revision: 0, host: { request: vi.fn() } },
  lookup: vi.fn(), observe: vi.fn(), read: vi.fn(), act: vi.fn(), open: vi.fn(), sequence: vi.fn(),
}))
vi.mock('../src/main/work-preview.js', () => ({ showWorkPreview: vi.fn() }))
vi.mock('../src/main/desktop-permission.js', async () => { const { desktopFailure } = await import('../src/main/desktop-failure.js'); return { permissionFailure: async (error: unknown, _lane: string, options?: Parameters<typeof desktopFailure>[1]) => desktopFailure(error, options) } })
vi.mock('electron', () => ({ nativeImage: {} }))
vi.mock('../src/main/desktop-access.js', () => ({ bindDesktopForLane: vi.fn(), desktopBinding: fake.lookup, desktopWindows: vi.fn(), catalogHost: () => ({ request: async () => [{ id: 'chatgpt', name: 'ChatGPT' }] }) }))
vi.mock('../src/main/desktop-control.js', () => ({ desktopObservation: fake.observe, setDesktopHandoverReset: vi.fn(), startDesktopControl: vi.fn(), openDesktopApp: fake.open, assertDesktopTurnNotStopped: vi.fn(), readControlledDesktop: fake.read, actOnDesktop: fake.act, desktopControlStatus: () => ({ lane: 'bot-one', state: 'running' }), withDesktopActivity: (_lane: string, run: () => Promise<unknown>) => run() }))
vi.mock('../src/main/desktop-sequence.js', () => ({ desktopSequence: fake.sequence }))
vi.mock('../src/main/desktop-host.js', () => ({ DesktopHost: { available: () => true } }))
vi.mock('../src/main/desktop-quiet.js', () => ({ quietVerdict: () => ({ verdict: 'bare', title: 'ChatGPT' }), quietScan: vi.fn(), quietSnapshot: vi.fn(), quietSet: vi.fn(), quietPress: vi.fn(), quietText: vi.fn(), quietControlName: vi.fn() }))
let { desktopAgentTools } = await import('../src/main/desktop-agent.js')
let desk = await mockedDesk()
const freshAgent = async (): Promise<void> => { vi.resetModules(); ({ desktopAgentTools } = await import('../src/main/desktop-agent.js')); (desk = await mockedDesk()) }
import { desktopInputArgs } from '../src/main/desktop-input-args.js'
import { outcomeChain } from '../src/main/desktop-outcome.js'
import { STILL_CHANGING } from '../src/main/desktop-settle.js'

const TASK = '챗지피티 앱 열고 hello만 써 놓아 줘'
const view = (value: string, name = 'Message'): DesktopObservationDto => ({
  snapshot: 's1', truncated: false, focusedControl: 'f1', bounds: { x: 0, y: 0, width: 100, height: 100 },
  nodes: [{ id: 'e1', runtimeId: 'f1', controlType: 'AXTextArea', name, value, bounds: { x: 0, y: 0, width: 100, height: 20 } },
    { id: 'e2', runtimeId: 'b1', controlType: 'AXButton', name: 'New chat', bounds: { x: 0, y: 40, width: 20, height: 20 } }],
})
type Json = Record<string, unknown> & { outcome?: { done: boolean; stillMoving: boolean; reason?: string } }
const approveAppAction = vi.fn(async () => true)
const turn = (task = TASK) => {
  const tools = desktopAgentTools('bot-one', desk)
  return async (name: string, args: Record<string, unknown>): Promise<Json> => JSON.parse(await tools.find(one => one.name === name)!.run(args, { task, approveAppAction } as never)) as Json
}
const pressed = () => [...fake.act.mock.calls.map(([, action]) => action as { kind: string }), ...fake.binding.host.request.mock.calls.map(([method]) => ({ kind: method as string }))].filter(one => one.kind === 'key')

beforeEach(async () => {
  await freshAgent()
  vi.clearAllMocks()
  fake.lookup.mockImplementation(() => fake.binding)
  fake.open.mockImplementation(async (_lane: string, _app: string, _signal: unknown, attachOnly?: boolean) => attachOnly ? '' : JSON.stringify({ opened: true, alreadyOpen: false, title: 'ChatGPT', windowVerified: true }))
  fake.binding.host.request = vi.fn(async (_method: string, args: Record<string, unknown>) => ({ sent: true, strategy: 'selected-text', expected: args['text'] }))
  fake.act.mockImplementation(async (_lane: string, action: { kind: string }) => { await fake.binding.host.request(action.kind, desktopInputArgs(action as never, view(''), {})); return 'dispatched' })
  fake.read.mockResolvedValue(view('hello'))
  fake.observe.mockImplementation(() => view(''))
})

describe('desktop wrap-up', () => {
  it('opens the app and leaves hello unsent', async () => {
    const run = turn()
    expect((await run('open_app', { app: 'ChatGPT' }))['opened']).toBe(true)
    await run('read_desktop', {})
    const typed = await run('desktop_action', { kind: 'type', reader: 'app', snapshot: 's1', text: 'hello' })
    expect(typed['typed']).toMatchObject({ verified: true })
    expect(Object.keys(typed)[0]).toBe('outcome')
    expect(typed.outcome).toEqual({ done: true, stillMoving: false })
    expect(pressed()).toEqual([])
    expect(approveAppAction).not.toHaveBeenCalled()
  })

  it('says not done with the reason, as facts in English whatever the ask\'s language', async () => {
    const missing = await turn()('open_app', { app: 'NoSuchApp' })
    expect(missing.outcome).toMatchObject({ done: false, stillMoving: false, reason: expect.stringMatching(/^could not open NoSuchApp/) })
    expect(Object.keys(missing.outcome!).sort()).toEqual(['done', 'reason', 'stillMoving'])
    fake.read.mockResolvedValue(view('hell'))
    const differs = await turn()('desktop_action', { kind: 'type', reader: 'app', snapshot: 's1', text: 'hello' })
    expect(differs.outcome).toEqual({ done: false, stillMoving: false, reason: 'the field holds "hell"' })
    fake.read.mockResolvedValue(view('draft hello'))
    const draft = await turn()('desktop_action', { kind: 'type', reader: 'app', snapshot: 's1', text: 'hello' })
    expect(draft['typed']).toMatchObject({ verified: false })
    expect(draft.outcome).toMatchObject({ done: false, reason: 'the field holds "draft hello"' })
    fake.read.mockResolvedValue(view('hello', 'Search chats'))
    expect((await turn()('desktop_action', { kind: 'type', reader: 'app', snapshot: 's1', text: 'hello' })).outcome).toMatchObject({ done: false, reason: 'the text field was not found' })
    fake.read.mockResolvedValue(view('hello'))
    const english = await turn('open ChatGPT and type hello')('open_app', { app: 'NoSuchApp' })
    expect(english.outcome).toEqual(missing.outcome)

    const add = (chain: ReturnType<typeof outcomeChain>, tool: string, args: Record<string, unknown>, result: object) => JSON.parse(chain.add(tool, args, JSON.stringify(result), TASK)) as Json
    const chain = outcomeChain()
    expect(add(chain, 'open_app', { app: 'ChatGPT' }, { opened: true, title: 'ChatGPT' }).outcome).toBeUndefined()
    expect(add(chain, 'desktop_action', { kind: 'click' }, { dispatched: true }).outcome).toBeUndefined()
    expect(add(chain, 'desktop_action', { kind: 'type', reader: 'app', text: 'hello' }, { typed: { verified: false, landed: 'hell' } }).outcome).toMatchObject({ done: false })
    expect(add(chain, 'app_press', {}, { dispatched: true }).outcome).toMatchObject({ done: false, reason: 'the field holds "hell"' })
    expect(add(chain, 'app_set', { text: 'hello' }, { landed: true, exact: false, value: 'hell' }).outcome).toMatchObject({ done: false })
    expect(add(chain, 'app_press', {}, { landed: true }).outcome).toMatchObject({ done: false })
    expect(add(chain, 'app_set', { text: 'hello' }, { landed: true, exact: true, value: 'priorhello' }).outcome).toMatchObject({ done: false, reason: 'the field holds "priorhello"' })
    expect(add(chain, 'app_set', { text: 'hello' }, { landed: true, exact: true, value: 'hello' }).outcome).toEqual({ done: true, stillMoving: false })
    expect(add(chain, 'app_press', {}, { landed: true }).outcome).toEqual({ done: true, stillMoving: false })
    expect(add(outcomeChain(), 'app_set', { text: 'hello' }, { landed: true, exact: true, value: 'hello', appNow: 'Message=hell', valueNow: 'hell' }).outcome).toMatchObject({ done: false, reason: 'the field holds "hell"' })
    expect(add(outcomeChain(), 'app_set', { text: 'hello' }, { landed: true, exact: true, value: 'hello', appNow: '', valueNow: null }).outcome).toMatchObject({ done: false, reason: 'the field could not be read back' })
    expect(add(outcomeChain(), 'app_set', { text: 'hello' }, { landed: true, exact: true, value: 'hello', appNow: '', valueNow: 'hello', setField: { name: 'Search chats', type: 'Edit' } }).outcome).toMatchObject({ done: false, reason: 'the text field was not found' })
    const long = 'a'.repeat(700)
    expect(add(outcomeChain(), 'app_set', { text: long }, { landed: true, exact: true, value: long, appNow: '', valueNow: long.slice(0, 600), setField: { name: 'Message', type: 'Edit' } }).outcome).toMatchObject({ done: true })
    expect(add(chain, 'desktop_action', { kind: 'key' }, { error: 'accessibility_denied', permission: 'accessibility' }).outcome!.reason).toBe('Accessibility permission is off')
    expect(add(outcomeChain(), 'desktop_sequence', { actions: [{ kind: 'type', reader: 'app', text: 'hello' }] }, { completed: 1, error: 'element_not_found' }).outcome).toMatchObject({ done: false, reason: 'the text field was not found' })
  })

  it('retries a missed click once after a fresh read', async () => {
    fake.read.mockResolvedValue(view(''))
    const run = turn()
    await run('open_app', { app: 'ChatGPT' })
    await run('read_desktop', {})
    const reads = fake.read.mock.calls.length
    const result = await run('desktop_action', { kind: 'click', snapshot: 's1', element: 'e2' })
    const clicks = fake.act.mock.calls.filter(([, action]) => (action as { kind: string }).kind === 'click')
    expect(clicks).toHaveLength(2)
    const between = fake.read.mock.invocationCallOrder.slice(reads).filter(order => order > fake.act.mock.invocationCallOrder[0]! && order < fake.act.mock.invocationCallOrder[1]!)
    expect(between.length).toBeGreaterThan(0)
    expect(result).toMatchObject({ retried: 1, noEffect: expect.any(String) })
    expect(result.outcome).toEqual({ done: false, stillMoving: false, reason: 'the click had no visible effect' })
  })

  it('never claims done while the window is moving', async () => {
    const chain = outcomeChain()
    const moving = JSON.parse(chain.add('desktop_action', { kind: 'type', reader: 'app', text: 'hello' }, JSON.stringify({ typed: { verified: true }, observation: view('hello'), stillChanging: STILL_CHANGING }), TASK)) as Json
    expect(moving.outcome).toEqual({ done: false, stillMoving: true, reason: 'the window was still changing, so it is not confirmed' })
    const sequence = JSON.parse(outcomeChain().add('desktop_sequence', { actions: [{ kind: 'type', reader: 'app', text: 'hello' }] }, JSON.stringify({ completed: 1, error: STILL_CHANGING }), TASK)) as Json
    expect(sequence.outcome).toMatchObject({ done: false, stillMoving: true })
    let count = 0
    fake.read.mockImplementation(async () => view('hello', `Message ${count++}`))
    const typed = await turn()('desktop_action', { kind: 'type', reader: 'app', snapshot: 's1', text: 'hello' })
    expect(typed['stillChanging']).toBe(STILL_CHANGING)
    expect(typed.outcome).toMatchObject({ done: false, stillMoving: true })
  })
})
