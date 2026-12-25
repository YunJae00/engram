import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deskSkills, type AgentTool, type DeskAction, type VaultPaths } from 'core'

const fake = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, desktopCapturer: {}, screen: {} }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: vi.fn() }))
vi.mock('../src/main/work-preview.js', () => ({ showWorkPreview: vi.fn() }))
vi.mock('../src/main/desktop-overlay.js', () => ({
  prepareControlOverlay: vi.fn(async () => '900'), updateControlOverlay: vi.fn(), hideControlOverlay: vi.fn(), overlayPointer: vi.fn(),
}))
vi.mock('../src/main/desktop-host.js', () => ({
  DesktopHost: class {
    closed = false
    static available() { return true }
    request = fake.request
    close() { this.closed = true }
  },
}))

let access: typeof import('../src/main/desktop-access.js')
let quiet: typeof import('../src/main/desktop-quiet.js')
const lane = 'bot-shared-host'
let windows: Record<string, unknown>[] = []
let scans = 0
const control = (id: string, type: string, name: string) => ({ id, type, name, value: '', can: { set: type === 'Edit', press: type === 'Button' }, enabled: true, offscreen: false, focused: false, secret: false })

beforeEach(async () => {
  vi.resetModules()
  fake.request.mockReset().mockImplementation(async (method: string, args: Record<string, unknown>) => {
    if (method === 'listWindows') return { windows }
    if (method === 'quietScan') return { title: 'Ledger', snapshot: (++scans).toString(16).padStart(32, '0'), controls: [control('c1', 'Edit', 'Message'), control('c2', 'Button', 'Post')], texts: [] }
    if (method === 'quietSet') return { landed: true, exact: true, value: args['text'] }
    if (method === 'quietPress') return { pressed: 'ax' }
    return {}
  })
  access = await import('../src/main/desktop-access.js')
  quiet = await import('../src/main/desktop-quiet.js')
})
afterEach(() => { access.closeDesktopAccess() })

it('reads two apps that share one process name as two different apps', async () => {
  windows = [
    { window: '310', pid: 410, title: 'Ledger', aliases: ['pythonw'], identity: 'a'.repeat(64), minimized: false },
    { window: '311', pid: 411, title: 'Canvas Board', aliases: ['pythonw'], identity: 'b'.repeat(64), minimized: false },
  ]
  const ledger = await quiet.quietScan(lane, 'Ledger', undefined)
  const board = await quiet.quietScan(lane, 'Canvas Board', undefined)
  expect(ledger.identity).toBe('a'.repeat(64))
  expect(board.identity).toBe('b'.repeat(64))
  expect(access.desktopBinding(lane)).toMatchObject({ window: '311', identity: 'b'.repeat(64) })
})

it('gives no identity when the helper cannot tell which app a window is, whatever its process name', async () => {
  windows = [
    { window: '320', pid: 420, title: 'Frame host window', aliases: ['ApplicationFrameHost'], identity: '', minimized: false },
    { window: '321', pid: 421, title: 'Older helper window', aliases: ['javaw'], minimized: false },
  ]
  expect((await quiet.quietScan(lane, 'Frame host window', undefined)).identity).toBe('')
  expect((await quiet.quietScan(lane, 'Older helper window', undefined)).identity).toBe('')
})

it('takes the new identity when the bound window is listed again under another app', async () => {
  windows = [{ window: '330', pid: 430, title: 'Notes window', aliases: ['msedgewebview2'], identity: 'c'.repeat(64), minimized: false }]
  expect((await quiet.quietScan(lane, 'Notes window', undefined)).identity).toBe('c'.repeat(64))
  windows = [{ window: '330', pid: 430, title: 'Notes window', aliases: ['msedgewebview2'], identity: 'd'.repeat(64), minimized: false }]
  await access.bindDesktopForLane(lane, { app: 'Notes window' })
  expect((await quiet.quietScan(lane, 'Notes window', undefined)).identity).toBe('d'.repeat(64))
})

it('reads browser windows without their own app id as no app, never as the shared browser process', async () => {
  windows = [
    { window: '340', pid: 440, title: 'Mail web app', aliases: ['msedge'], identity: '', minimized: false },
    { window: '341', pid: 440, title: 'Chat web app', aliases: ['msedge'], identity: '', minimized: false },
  ]
  expect((await quiet.quietScan(lane, 'Mail web app', undefined)).identity).toBe('')
  expect((await quiet.quietScan(lane, 'Chat web app', undefined)).identity).toBe('')
  expect(access.desktopBinding(lane)).toMatchObject({ window: '341', identity: '' })
})

it('reads a window whose app changed under the same handle, title and process as no app until it reads the same app twice', async () => {
  windows = [{ window: '350', pid: 450, title: 'Ledger', aliases: ['pythonw'], identity: 'a'.repeat(64), minimized: false }]
  expect((await quiet.quietScan(lane, 'Ledger', undefined)).identity).toBe('a'.repeat(64))
  windows = [{ window: '350', pid: 450, title: 'Ledger', aliases: ['pythonw'], identity: 'b'.repeat(64), minimized: false }]
  expect((await quiet.quietScan(lane, 'Ledger', undefined)).identity).toBe('')
  expect((await quiet.quietScan(lane, 'Ledger', undefined)).identity).toBe('b'.repeat(64))
})

it('reads a bound window that is gone or now belongs to another process as no app', async () => {
  windows = [{ window: '360', pid: 460, title: 'Ledger', aliases: ['pythonw'], identity: 'a'.repeat(64), minimized: false }]
  expect((await quiet.quietScan(lane, 'Ledger', undefined)).identity).toBe('a'.repeat(64))
  windows = [{ window: '360', pid: 461, title: 'Ledger', aliases: ['pythonw'], identity: 'a'.repeat(64), minimized: false }]
  expect((await quiet.quietScan(lane, 'Ledger', undefined)).identity).toBe('')
  windows = [{ window: '361', pid: 460, title: 'Ledger', aliases: ['pythonw'], identity: 'a'.repeat(64), minimized: false }]
  expect((await quiet.quietScan(lane, 'Ledger', undefined)).identity).toBe('')
})

const GOAL = 'Send the totals to the group'
const act = (over: Partial<DeskAction>): DeskAction => ({ do: 'wait', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, ...over })

async function replayInto(app: string, onSet: () => void = () => undefined) {
  const { deskLoop } = await import('../src/main/desk-loop.js')
  const skills = deskSkills({ cache: join(await mkdtemp(join(tmpdir(), 'engram-identity-skills-')), '.engram') } as VaultPaths)
  const stored = [{ ...act({ do: 'set', name: 'Message', role: 'Edit', text: 'Totals', reader: 'people' }), expect: { name: 'Post', role: 'Button' } }, { ...act({ do: 'press', name: 'Post', role: 'Button' }), expect: null }]
  for (let round = 0; round < 2; round++) await skills.record(app, GOAL, stored)
  const seen = (snapshot: { snapshot: string }) => `Ledger [window:0:0] — snapshot ${snapshot.snapshot}`
  const tool = (name: string, run: (args: Record<string, unknown>) => Promise<string>): AgentTool => ({ name, description: name, argsSchema: {}, effect: 'act', run })
  const tools = [
    tool('app_read', async args => seen(await quiet.quietScan(lane, String(args['app']), undefined))),
    tool('app_set', async args => {
      const result = await quiet.quietSet(lane, String(args['app']), String(args['snapshot']), String(args['control']), String(args['text']), undefined)
      onSet()
      return JSON.stringify({ ...result, appNow: seen(await quiet.quietScan(lane, String(args['app']), undefined)) })
    }),
    tool('app_press', async args => JSON.stringify({ ...await quiet.quietPress(lane, String(args['app']), String(args['snapshot']), String(args['control'])), appNow: seen(await quiet.quietScan(lane, String(args['app']), undefined)) })),
  ]
  const planner = vi.fn(async () => ({ say: null, actions: [], vision: false, done: true }))
  await deskLoop({ goal: GOAL, app: 'Ledger', tools, context: { task: GOAL }, observation: quiet.quietSnapshot, windows: async () => [{ name: 'Ledger' }], said: () => new Promise(() => undefined), sound: () => new Promise(() => undefined), step: () => undefined, plan: planner, skills })
  return { planner, acted: fake.request.mock.calls.map(([method]) => String(method)).filter(method => method === 'quietSet' || method === 'quietPress') }
}

it('never replays a stored task when the bound window now holds another app', async () => {
  windows = [{ window: '370', pid: 470, title: 'Ledger', aliases: ['pythonw'], identity: 'a'.repeat(64), minimized: false }]
  await quiet.quietScan(lane, 'Ledger', undefined)
  windows = [{ window: '370', pid: 470, title: 'Ledger', aliases: ['pythonw'], identity: 'b'.repeat(64), minimized: false }]
  const run = await replayInto('a'.repeat(64))
  expect(run.acted).toEqual([])
  expect(run.planner).toHaveBeenCalledOnce()
})

it('stops a replay before its next step when the window turns into another app after a replayed step', async () => {
  windows = [{ window: '380', pid: 480, title: 'Ledger', aliases: ['pythonw'], identity: 'a'.repeat(64), minimized: false }]
  const run = await replayInto('a'.repeat(64), () => { windows = [{ window: '380', pid: 480, title: 'Ledger', aliases: ['pythonw'], identity: 'b'.repeat(64), minimized: false }] })
  expect(run.acted).toEqual(['quietSet'])
  expect(run.planner).toHaveBeenCalledOnce()
})

it('replays a stored task while the window keeps reading as the same app', async () => {
  windows = [{ window: '390', pid: 490, title: 'Ledger', aliases: ['pythonw'], identity: 'a'.repeat(64), minimized: false }]
  const run = await replayInto('a'.repeat(64))
  expect(run.acted).toEqual(['quietSet', 'quietPress'])
  expect(run.planner).not.toHaveBeenCalled()
})
