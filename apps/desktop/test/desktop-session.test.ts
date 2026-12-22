import { beforeEach, describe, expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({ settings: vi.fn(), engines: vi.fn(), bindings: vi.fn(), available: vi.fn(), control: vi.fn(), subscribe: undefined as ((listener: () => void) => () => void) | undefined, tell: undefined as ((event: unknown) => void) | undefined }))
vi.mock('../src/renderer/src/lib/appPreviewStream.js', () => ({ syncAppPreviewStreams: vi.fn() }))
vi.mock('react', () => ({ useSyncExternalStore: (subscribe: (listener: () => void) => () => void, snapshot: () => unknown) => { fake.subscribe = subscribe; return snapshot() } }))
vi.mock('../src/renderer/src/api.js', () => ({ api: {
  desktopAvailable: fake.available, desktopBindings: fake.bindings, desktopControlStatus: fake.control,
  settingsGet: fake.settings, engines: fake.engines,
  onEvent: (hear: (event: unknown) => void) => { fake.tell = hear; return () => { fake.tell = undefined } },
} }))
import { refreshDesktop, useDesktopSession } from '../src/renderer/src/lib/desktopSession.js'

beforeEach(() => {
  vi.clearAllMocks()
  fake.bindings.mockResolvedValue([])
  fake.available.mockResolvedValue(true)
  fake.control.mockResolvedValue({ state: 'idle' })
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

describe('who has the computer', () => {
  const running = { state: 'running', lane: 'bot-one' }, paused = { state: 'paused', lane: 'bot-one', resumable: false }
  const held = <T>() => { let give!: (value: T) => void; return { read: new Promise<T>(done => { give = done }), give } }
  const open = () => { useDesktopSession(); return fake.subscribe!(() => undefined) }

  it.each([['idle', running], ['running', paused], ['running', { state: 'idle' }]])('a read of %s that was under way never replaces what was told meanwhile', async (state, told) => {
    const engines = held<unknown[]>()
    fake.control.mockResolvedValue({ state })
    fake.engines.mockReturnValueOnce(engines.read)
    const close = open()
    await vi.waitFor(() => expect(fake.engines).toHaveBeenCalledOnce())
    fake.tell!({ type: 'desktop:control', control: told })
    engines.give([{ id: 'claude', installed: true, loggedIn: true, desktopToolIsolation: true }])
    await vi.waitFor(() => expect(useDesktopSession().controlSupported).toBe(true))
    expect(useDesktopSession().control).toEqual(told)
    close()
  })
  it('a late word that the computer is not available keeps what was told meanwhile', async () => {
    const available = held<boolean>()
    fake.available.mockReturnValueOnce(available.read)
    const close = open()
    fake.tell!({ type: 'desktop:control', control: running })
    available.give(false)
    await vi.waitFor(() => expect(useDesktopSession().available).toBe(false))
    expect(useDesktopSession().control).toEqual(running)
    close()
  })
  it('the next read after that is taken', async () => {
    const close = open()
    fake.tell!({ type: 'desktop:control', control: running })
    await refreshDesktop()
    expect(useDesktopSession().control).toEqual({ state: 'idle' })
    close()
  })
})
