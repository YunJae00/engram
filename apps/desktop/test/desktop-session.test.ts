import { beforeEach, describe, expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({ settings: vi.fn(), engines: vi.fn(), bindings: vi.fn() }))
vi.mock('../src/renderer/src/lib/appPreviewStream.js', () => ({ syncAppPreviewStreams: vi.fn() }))
vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot() }))
vi.mock('../src/renderer/src/api.js', () => ({ api: {
  desktopAvailable: async () => true, desktopBindings: fake.bindings, desktopControlStatus: async () => ({ state: 'idle' }),
  settingsGet: fake.settings, engines: fake.engines,
} }))
import { refreshDesktop, useDesktopSession } from '../src/renderer/src/lib/desktopSession.js'

beforeEach(() => {
  vi.clearAllMocks()
  fake.bindings.mockResolvedValue([])
  fake.settings.mockResolvedValue({ defaultEngine: 'claude' })
  fake.engines.mockResolvedValue([{ id: 'claude', installed: true, loggedIn: true, desktopToolIsolation: true }])
})
describe('selected connection desktop capability', () => {
  it('enables control only for the explicitly supported selected connection', async () => {
    await refreshDesktop()
    expect(useDesktopSession().controlSupported).toBe(true)
  })
  it.each([undefined, false])('fails closed for missing or false capability (%s)', async (desktopToolIsolation) => {
    fake.engines.mockResolvedValue([{ id: 'claude', installed: true, loggedIn: true, desktopToolIsolation }])
    await refreshDesktop()
    expect(useDesktopSession().controlSupported).toBe(false)
  })
  it('does not substitute another supported connection for the selected unsupported one', async () => {
    fake.settings.mockResolvedValue({ defaultEngine: 'codex' })
    fake.engines.mockResolvedValue([
      { id: 'claude', installed: true, loggedIn: true, desktopToolIsolation: false },
      { id: 'codex', installed: true, loggedIn: true, desktopToolIsolation: true },
    ])
    await refreshDesktop()
    expect(useDesktopSession().controlSupported).toBe(false)
  })
  it('clears stale capability when the connection or settings cannot be read', async () => {
    await refreshDesktop()
    fake.engines.mockRejectedValueOnce(new Error('Connections unavailable'))
    await refreshDesktop()
    expect(useDesktopSession()).toMatchObject({ controlSupported: false, error: 'Connections unavailable' })
  })
  it('does not enable a disconnected engine even when its implementation supports isolation', async () => {
    fake.engines.mockResolvedValue([{ id: 'claude', installed: true, loggedIn: false, desktopToolIsolation: true }])
    await refreshDesktop()
    expect(useDesktopSession().controlSupported).toBe(false)
  })
  it('does not let a stale selected-engine read restore capability after a switch', async () => {
    type Rows = { id: string; installed: boolean; loggedIn: boolean; desktopToolIsolation: boolean }[]
    let resolve!: (value: Rows) => void
    fake.engines.mockReturnValueOnce(new Promise<Rows>((done) => { resolve = done }))
    const old = refreshDesktop()
    await vi.waitFor(() => expect(fake.engines).toHaveBeenCalledOnce())
    fake.engines.mockResolvedValue([{ id: 'claude', installed: true, loggedIn: false, desktopToolIsolation: true }])
    await refreshDesktop()
    expect(useDesktopSession().controlSupported).toBe(false)
    resolve([{ id: 'claude', installed: true, loggedIn: true, desktopToolIsolation: true }])
    await old
    expect(useDesktopSession().controlSupported).toBe(false)
  })
})
