import { beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>(), owner: { webContents: { mainFrame: {} } }, save: vi.fn(), test: vi.fn(), clear: vi.fn(), update: vi.fn(), ok: vi.fn(), broadcast: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, action: (...args: unknown[]) => unknown) => fake.handlers.set(name, action) } }))
vi.mock('core', async importOriginal => ({ ...await importOriginal<typeof import('core')>(), engineBackoff: { noteOk: vi.fn() } }))
vi.mock('../src/main/desktop-access.js', () => ({ desktopOwner: () => fake.owner }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: fake.broadcast, markEngineOk: fake.ok }))
vi.mock('../src/main/brain-connections.js', () => ({ brainConnectionDto: vi.fn(), loadBrainConnections: vi.fn(), setBrainConnection: fake.save, testBrainConnection: fake.test, clearBrainConnection: fake.clear, ConnectionError: class extends Error { constructor(readonly code: string, message: string) { super(message) } } }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('../src/main/settings.js', () => ({ updateSettings: fake.update }))
import { registerConnectionIpc } from '../src/main/brain-connection-ipc.js'

const sender = () => ({ sender: fake.owner.webContents, senderFrame: fake.owner.webContents.mainFrame })
const invoke = (name: string, event: unknown, ...args: unknown[]) => fake.handlers.get(`brain:${name}`)!(event, ...args)
const changed = vi.fn()
beforeEach(() => {
  vi.clearAllMocks(); fake.handlers.clear(); registerConnectionIpc(changed)
  fake.save.mockResolvedValue({ provider: 'codex', model: 'gateway-model', usable: true })
  fake.update.mockImplementation(async transform => transform({ aiSelections: { filing: { engine: 'codex', model: 'old' }, chat: { engine: 'claude', model: 'keep' } } }))
})

it('accepts only the main settings window and its top frame', () => {
  for (const event of [{ sender: {} }, { ...sender(), senderFrame: {} }]) expect(() => invoke('connectionSet', event, 'codex', {})).toThrow(/main window/)
  expect(fake.save).not.toHaveBeenCalled()
})

it('updates only matching model selections after a completed connection test', async () => {
  await invoke('connectionSet', sender(), 'codex', { baseUrl: 'https://example.com', key: 'test', model: 'gateway-model' })
  expect(fake.broadcast).toHaveBeenCalledWith({ type: 'settings:changed', settings: { codexModel: 'gateway-model', aiSelections: { filing: { engine: 'codex', model: 'gateway-model' }, chat: { engine: 'claude', model: 'keep' } } } })
  expect(fake.ok).toHaveBeenCalledWith('codex')
  expect(changed).toHaveBeenCalledWith('codex')
})

it('does not change settings or healthy state after a failed model test', async () => {
  const { ConnectionError } = await import('../src/main/brain-connections.js')
  fake.save.mockRejectedValueOnce(new ConnectionError('incomplete', 'Model did not answer'))
  expect(await invoke('connectionSet', sender(), 'codex', {})).toEqual({ error: 'incomplete' })
  fake.save.mockRejectedValueOnce(new Error('disk full at /Users/someone/connections.json'))
  expect(await invoke('connectionSet', sender(), 'codex', {})).toEqual({ error: 'failed' })
  expect(fake.ok).not.toHaveBeenCalled(); expect(fake.update).not.toHaveBeenCalled()
})

it('knows the two AI connections and the planning connection, and refuses any other without saving or changing anything', async () => {
  for (const provider of ['decision', 'gateway']) await expect(invoke('connectionSet', sender(), provider, { baseUrl: 'https://example.com', key: 'k', model: 'm' })).rejects.toThrow(/Unknown brain/)
  expect(fake.save).not.toHaveBeenCalled(); expect(fake.update).not.toHaveBeenCalled(); expect(fake.ok).not.toHaveBeenCalled(); expect(changed).not.toHaveBeenCalled()
})

it('the planning connection is saved and removed without touching the AI model settings, the engine state or the engines', async () => {
  fake.save.mockResolvedValue({ provider: 'hands', model: 'own-planner', usable: true, wire: 'claude' })
  expect(await invoke('connectionSet', sender(), 'hands', { baseUrl: 'https://example.com', key: 'k', model: 'own-planner', wire: 'claude' })).toMatchObject({ provider: 'hands', wire: 'claude' })
  expect(fake.save).toHaveBeenCalledWith('hands', { baseUrl: 'https://example.com', key: 'k', model: 'own-planner', wire: 'claude' })
  await invoke('connectionClear', sender(), 'hands')
  expect(fake.clear).toHaveBeenCalledWith('hands')
  expect(fake.update).not.toHaveBeenCalled(); expect(fake.ok).not.toHaveBeenCalled(); expect(fake.broadcast).not.toHaveBeenCalled(); expect(changed).not.toHaveBeenCalled()
})

it('the test button answers with ok or one cause code, never with the raw error', async () => {
  fake.test.mockResolvedValueOnce(null)
  expect(await invoke('connectionTest', sender(), 'hands', { baseUrl: 'https://example.com', key: 'k', model: 'm', wire: 'codex' })).toEqual({ ok: true })
  fake.test.mockResolvedValueOnce('refused')
  expect(await invoke('connectionTest', sender(), 'claude', { baseUrl: 'https://example.com', key: 'k', model: 'm' })).toEqual({ error: 'refused' })
  fake.test.mockRejectedValueOnce(new Error('ECONNRESET 10.0.0.4'))
  expect(await invoke('connectionTest', sender(), 'codex', { baseUrl: 'https://example.com', key: 'k', model: 'm' })).toEqual({ error: 'failed' })
  expect(fake.save).not.toHaveBeenCalled()
})
