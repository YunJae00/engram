import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineCwd } from 'core'

const fixture = vi.hoisted(() => ({ root: '', query: vi.fn(), binary: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.root } }))
vi.mock('../src/main/brain-connections.js', () => ({ connectionFetch: vi.fn(), loadBrainConnections: async () => ({}), hasBrainConnection: () => false, brainConnection: () => null, probeConnection: vi.fn(), clearBrainConnection: vi.fn(), connectionEnvironment: () => ({}) }))
vi.mock('../src/main/claude-runtime.js', () => ({ afterFirstClaudeSession: async () => undefined, claudeSessionStarted: () => {}, installedClaudeBinary: fixture.binary, loadClaudeSdk: async () => ({ query: fixture.query }) }))
vi.mock('../src/main/engine-cloud.js', async original => ({
  ...await original<typeof import('../src/main/engine-cloud.js')>(),
  claudeBinary: fixture.binary,
  withHelpersOnPath: () => ({ PATH: 'fixture-runtime-path' }),
}))
vi.mock('../src/renderer/src/api.js', () => {
  const never = () => new Promise(() => undefined)
  const api = new Proxy({}, { get: (_target, key) => key === 'onEvent' ? () => () => undefined : never })
  return { api, apiErrorText: (message: string) => message }
})
vi.mock('../src/renderer/src/state-slices.js', () => ({
  useShellState: () => ({ engines: [], enginesDetected: true, pendingWork: { inbox: 0, notes: 0 } }),
}))
vi.mock('../src/renderer/src/lib/accountProfiles.js', () => ({ useAccountProfiles: () => null }))
vi.mock('../src/renderer/src/lib/accountUsage.js', () => ({ useAccountUsage: () => [], useAccountUsageChecking: () => false, refreshAccountUsage: async () => undefined }))
vi.mock('../src/renderer/src/components/BotAvatar.js', () => ({ BotAvatar: () => null, useAvatarTheme: () => 'light' }))

import { chosenTier } from '../src/main/engine-claude.js'
import { claudeEngine } from '../src/main/engine-cloud.js'
import { loadSettings } from '../src/main/settings.js'
import { AppNotices } from '../src/renderer/src/components/AppNotices.js'
import { ListBody } from '../src/renderer/src/list/ListWindow.js'
import { Onboarding } from '../src/renderer/src/views/Onboarding.js'

const PICKERS = /model-picker|provider-pick|effort|onboard-choice|onboard-choose-|onboard-model/
const RENDERER = resolve(__dirname, '../src/renderer/src')
const code = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(one => one.isDirectory() ? code(join(dir, one.name)) : /\.tsx?$/.test(one.name) && !/^i18n/.test(one.name) ? [join(dir, one.name)] : [])
const WORKDIR = 'C:/tmp' as EngineCwd

beforeEach(() => {
  vi.clearAllMocks()
  fixture.binary.mockReturnValue('fixture-claude')
  fixture.query.mockImplementation(async function* () { yield { type: 'result', subtype: 'success', result: 'fixture answer' } })
})
afterEach(() => { vi.unstubAllEnvs() })

describe('one engine, no knobs', () => {
  it('runs everything on haiku and only the build step on the Opus tier the bundled runtime accepts', () => {
    vi.stubEnv('ENGRAM_CLAUDE_MODEL', '')
    expect(chosenTier().model).toBe('claude-haiku-5-5')
    expect(chosenTier('small').model).toBe('claude-haiku-5-5')
    expect(chosenTier('big').model).toBe('opus')
    expect(chosenTier('big', '0.3.280').model).toBe('claude-opus-5-5')
  })

  it('puts ENGRAM_CLAUDE_MODEL before a chosen model, and never reads the model from the variables of the vendor', () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://gateway.example')
    vi.stubEnv('ANTHROPIC_MODEL', 'gateway-model')
    vi.stubEnv('ENGRAM_CLAUDE_MODEL', '')
    expect(chosenTier('big').model).toBe('opus')
    vi.stubEnv('ENGRAM_CLAUDE_MODEL', 'fixture-model')
    expect(chosenTier('big').model).toBe('fixture-model')
    expect(chosenTier('small').model).toBe('fixture-model')
    expect(chosenTier('big', undefined, 'sonnet').model).toBe('fixture-model')
  })

  it('runs the model given for a call on either tier, and never one it finds in the settings file itself', async () => {
    vi.stubEnv('ENGRAM_CLAUDE_MODEL', '')
    await mkdir(resolve('tmp'), { recursive: true })
    fixture.root = await mkdtemp(resolve('tmp/one-engine-run-'))
    await writeFile(resolve(fixture.root, 'settings.json'), JSON.stringify({ claudeModel: 'sonnet' }))
    const engine = claudeEngine()
    for await (const event of engine.run({ prompt: 'Hi', workdir: WORKDIR })) void event
    expect(fixture.query.mock.lastCall![0].options.model).toBe('claude-haiku-5-5')
    for await (const event of engine.run({ prompt: 'Hi', workdir: WORKDIR, model: 'sonnet' })) void event
    expect(fixture.query.mock.lastCall![0].options.model).toBe('sonnet')
    for await (const event of engine.run({ prompt: 'Hi', workdir: WORKDIR, tier: 'big', model: 'sonnet' })) void event
    expect(fixture.query.mock.lastCall![0].options.model).toBe('sonnet')
  })

  it('keeps a stored ChatGPT choice for every scope, falls back to Claude for an unknown one, and drops stored effort', async () => {
    await mkdir(resolve('tmp'), { recursive: true })
    fixture.root = await mkdtemp(resolve('tmp/one-engine-settings-'))
    await writeFile(resolve(fixture.root, 'settings.json'), JSON.stringify({
      defaultEngine: 'codex', claudeModel: 'sonnet', claudeEffort: 'low', codexEffort: 'high',
      aiSelections: { filing: { engine: 'codex', model: 'gpt', effort: 'high' } },
    }))
    const loaded = await loadSettings()
    expect(loaded.defaultEngine).toBe('codex')
    expect(loaded.aiSelections['filing']?.engine).toBe('codex')
    expect(loaded.aiSelections['filing']).not.toHaveProperty('effort')
    expect(loaded).not.toHaveProperty('claudeEffort')
    expect(loaded).not.toHaveProperty('codexEffort')
    expect(loaded.claudeModel).toBe('sonnet')
    await writeFile(resolve(fixture.root, 'settings.json'), JSON.stringify({ defaultEngine: 'gemini', aiSelections: { filing: { engine: 'codex', model: '' } } }))
    const unknown = await loadSettings()
    expect(unknown.defaultEngine).toBe('claude')
    expect(unknown.aiSelections['filing']?.engine).toBe('claude')
  })

  it('renders no model or effort picker in the list window, its notices or onboarding, and onboarding offers a sign-in to either vendor', () => {
    const list = renderToStaticMarkup(createElement(ListBody, { rows: { people: [{ rows: [{ room: 'b1', kind: 'bot', name: 'Helper', line: 'Hi', lang: 'en', mine: false, unread: 0, working: false }] }], chats: [] }, personName: 'Me', onSettings: vi.fn() }))
    expect(list).toContain('Helper')
    expect(list).not.toMatch(PICKERS)
    expect(list).not.toContain('ChatGPT')
    const notices = renderToStaticMarkup(createElement(AppNotices, { engines: [{ id: 'claude', healthy: false, healthReason: 'auth' }] as never, enginesDetected: true, pendingWork: { inbox: 0, notes: 0 }, update: null, vaultReady: true, onOpenSettings: vi.fn() }))
    expect(notices).toContain('Claude')
    expect(notices).not.toMatch(PICKERS)
    expect(notices).not.toContain('ChatGPT')
    const onboarding = renderToStaticMarkup(createElement(Onboarding))
    expect(onboarding).toContain('onboard-step-1')
    expect(onboarding).toContain('Claude')
    expect(onboarding).toContain('ChatGPT')
    expect(onboarding).not.toMatch(PICKERS)
  })

  it('has no engine, model or effort picker anywhere in the renderer, the developer task one included', () => {
    for (const gone of ['components/ModelPicker.tsx', 'components/DeveloperSettings.tsx', 'components/DeveloperPanePicker.tsx']) expect(existsSync(join(RENDERER, gone)), gone).toBe(false)
    const found = code(RENDERER).filter(file => /ModelPicker|"model-picker"|provider-pick|[Ee]ffort|onboard-choice|onboard-choose-|onboard-model/.test(readFileSync(file, 'utf8')))
    expect(found).toEqual([])
  })
})

describe('usage limit in a conversation', () => {
  it('never hands the turn to another engine and tells the person when it can resume', async () => {
    const { readFile } = await import('node:fs/promises')
    const source = await readFile(resolve(__dirname, '../src/main/ipc.ts'), 'utf8')
    expect(source).not.toMatch(/switch: \$\{brainName/)
    expect(source).not.toMatch(/switchTo = /)
    expect(source).not.toMatch(/chatEngine\(ctx\.engines, request\.engineId\)/)
    expect(source).toMatch(/usageLimitMessage\(/)
    expect(source).toMatch(/if \(turn\) \{ void noteEngineFailure\(engine, kind, ctx\)\.then\(\(\) => revalidateEngines\(ctx\)\); throw err \}/)
    expect(source.indexOf('if (turn) { void noteEngineFailure')).toBeGreaterThan(source.indexOf("if (kind === 'quota') noteLimited(engine.id, channel"))
    expect(source.indexOf("if (!engine || isLimited(engine.id, channel)) {")).toBeGreaterThan(source.indexOf('recordedRequests.add(request)'))
    expect(source).toMatch(/if \(kind === 'quota'\) \{/)
    const pre = source.slice(source.indexOf('const sayHeld = async'), source.indexOf("if (!engine || isLimited(engine.id, channel)) {") + 500)
    expect(pre).toMatch(/await sayHeld\(engine \? usageLimitMessage\(korean, limitedAt\(engine.id, channel\)\) : signInMessage\(korean\), !engine\)/)
    expect(pre).toMatch(/appendBotTurn\(paths, bot\.id, \{ role: 'assistant', text: said/)
    expect(pre).toMatch(/turnOutcomes\.set\(channel, \{ answer: said, asked: true/)
  })
})
