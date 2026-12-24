import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { auditDir, createBot, initVault, loadBots, readBotTranscript, resetBotsToV2, type VaultPaths } from 'core'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { NO_ERROR, visibleRows } from './peer-world.js'

const TMP = join(fileURLToPath(new URL('../../../tmp', import.meta.url)))
const MAIN = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const APPS = [{ name: 'Pantry', controls: [{ name: 'List', type: 'TextArea', set: true }] }]
const PLAN = { say: null, vision: false, done: true, actions: [] }
const ASK = '팬트리 앱 목록에 우유 적어줘'
const FIRST = '팬트리 앱 목록부터 열게요.'
const PARTIAL = '아 우유 말고'
const STEER = '아 우유 말고 두유로 적어줘'
const ANSWER = '팬트리 목록에 두유로 적었어요.'
const GOALS = ['Write milk in the Pantry list', 'Write soy milk instead of milk in the Pantry list']

interface Entry { at: string; kind: string; tool?: string; detail?: string }

let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function useApp(paths: VaultPaths): Promise<Entry[]> {
  const dir = auditDir(paths)
  const files = await readdir(dir).catch(() => [] as string[])
  const lines = (await Promise.all(files.filter(file => file.endsWith('.jsonl')).map(file => readFile(join(dir, file), 'utf8')))).join('\n')
  return lines.split('\n').filter(Boolean).map(line => JSON.parse(line) as Entry).filter(entry => entry.tool === 'use_app' || entry.detail?.startsWith('use_app'))
}

test('speaking while an app task runs holds it at the first sound and ends the run at the first words, a partial sends nothing, and the final goes the typed path into one answer', async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-voice-')), profile = await mkdtemp(join(TMP, 'e2e-voice-profile-')), mock = await mkdtemp(join(TMP, 'e2e-voice-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: { [lead.name]: [[{ say: FIRST }, { tool: 'use_app', args: { app: 'Pantry', goal: GOALS[0] } }, { tool: 'use_app', args: { app: 'Pantry', goal: GOALS[0] } }, { tool: 'use_app', args: { app: 'Pantry', goal: GOALS[1] } }, { say: ANSWER }]] } }))
  await writeFile(join(mock, 'default.json'), JSON.stringify(PLAN))
  const desk = join(mock, 'desk.apps')
  await writeFile(desk, JSON.stringify(APPS))
  app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_TEST_DESK: desk, ENGRAM_TEST_MOCK_GAP_MS: '1500',
    ENGRAM_TEST_SPEECH: 'ready', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const speak = (event: Record<string, unknown>) => app!.evaluate((_, { room, event }) => (globalThis as unknown as { __engramSpeech(room: string, event: unknown): void }).__engramSpeech(room, event), { room: lead.id, event })
  const list = await listWindow(app)
  const room = list.locator('[data-testid=main-room]')
  const input = room.getByTestId('bots-input')
  await expect(input).toBeVisible()
  await input.fill(ASK)
  await input.press('Enter')
  await expect.poll(async () => (await useApp(paths)).filter(entry => entry.kind === 'step').length, { timeout: 30_000 }).toBe(1)
  await speak({ onset: true })
  expect((await useApp(paths)).filter(entry => entry.kind === 'result')).toEqual([])
  await speak({ final: false, text: PARTIAL })
  await expect.poll(async () => (await useApp(paths)).filter(entry => entry.kind === 'result').map(entry => (JSON.parse(entry.detail!) as { status: string }).status)[0], { timeout: 30_000 }).toBe('interrupted')
  await expect.poll(async () => (await readBotTranscript(paths, lead.id)).filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual([ASK])
  await speak({ final: true, text: STEER })
  await expect.poll(async () => (await useApp(paths)).filter(entry => entry.kind === 'result').length, { timeout: 30_000 }).toBe(3)
  const results = (await useApp(paths)).filter(entry => entry.kind === 'result')
  expect(results.map(entry => (JSON.parse(entry.detail!) as { status: string }).status).at(-1)).toBe('done')
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${ASK}`, `봇:${FIRST}`, `나:${STEER}`, `봇:${ANSWER}`])
  const stored = async (role: string) => (await readBotTranscript(paths, lead.id)).filter(turn => !turn.progress && turn.role === role).map(turn => turn.text)
  await expect.poll(() => stored('user'), { timeout: 20_000 }).toEqual([ASK, STEER])
  await expect.poll(() => stored('assistant'), { timeout: 20_000 }).toEqual([FIRST, ANSWER])
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
  await expect(room.locator('[role=alert]')).toHaveCount(0)
})

test('a spoken stop word takes the exact stop path while the lead works', async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-voice-stop-')), profile = await mkdtemp(join(TMP, 'e2e-voice-stop-profile-')), mock = await mkdtemp(join(TMP, 'e2e-voice-stop-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: { [lead.name]: [[{ say: FIRST }, { tool: 'use_app', args: { app: 'Pantry', goal: GOALS[0] } }, { say: ANSWER }]] } }))
  await writeFile(join(mock, 'default.json'), JSON.stringify(PLAN))
  const desk = join(mock, 'desk.apps')
  await writeFile(desk, JSON.stringify(APPS))
  app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_TEST_DESK: desk, ENGRAM_TEST_MOCK_GAP_MS: '1500',
    ENGRAM_TEST_SPEECH: 'ready', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(app)
  const room = list.locator('[data-testid=main-room]')
  const input = room.getByTestId('bots-input')
  await expect(input).toBeVisible()
  await input.fill(ASK)
  await input.press('Enter')
  await expect.poll(async () => (await useApp(paths)).filter(entry => entry.kind === 'step').length, { timeout: 30_000 }).toBe(1)
  await app.evaluate((_, room) => (globalThis as unknown as { __engramSpeech(room: string, event: unknown): void }).__engramSpeech(room, { final: true, text: '멈춰.' }), lead.id)
  await expect.poll(() => visibleRows(room), { timeout: 10_000 }).toEqual([`나:${ASK}`, `봇:${FIRST}`, '나:멈춰.', '봇:멈췄어요.'])
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
  await expect(room.locator('[role=alert]')).toHaveCount(0)
})

test('a final for a room that is not on screen is still stored and answered in that room, and the open room gets nothing', async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-voice-away-')), profile = await mkdtemp(join(TMP, 'e2e-voice-away-profile-')), mock = await mkdtemp(join(TMP, 'e2e-voice-away-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  const other = await createBot(paths, { name: '서연' })
  const SAID = '내일 오전 회의 시간 정리해 줘'
  const REPLY = '내일 오전 회의는 10시예요.'
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: { [other.name]: [[{ say: REPLY }]] } }))
  app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock,
    ENGRAM_TEST_SPEECH: 'ready', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(app)
  const room = list.locator('[data-testid=main-room]')
  await expect(room.getByTestId('bots-input')).toBeVisible()
  await app.evaluate((_, { room, text }) => (globalThis as unknown as { __engramSpeech(room: string, event: unknown): void }).__engramSpeech(room, { final: true, text }), { room: other.id, text: SAID })
  await expect.poll(async () => (await readBotTranscript(paths, other.id)).filter(turn => !turn.progress).map(turn => `${turn.role}:${turn.text}`), { timeout: 30_000 }).toEqual([`user:${SAID}`, `assistant:${REPLY}`])
  expect((await readBotTranscript(paths, lead.id)).filter(turn => turn.role === 'user')).toEqual([])
  expect(await visibleRows(room)).not.toContain(`나:${SAID}`)
})
