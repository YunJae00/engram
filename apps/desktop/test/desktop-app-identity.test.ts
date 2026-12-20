import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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

beforeEach(async () => {
  vi.resetModules()
  fake.request.mockReset().mockImplementation(async (method: string, args: Record<string, unknown>) => {
    if (method === 'listWindows') return { windows }
    if (method === 'quietScan') return { snapshot: `snap-${String(args['window'])}`, controls: [], texts: [] }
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
