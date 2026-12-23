import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { auditDir, initVault, loadBots, readBotTranscript, resetBotsToV2, type VaultPaths } from 'core'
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

test('a message sent while an app task runs ends that run, the lead restarts it with the new scope, and one answer lands', async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-steer-')), profile = await mkdtemp(join(TMP, 'e2e-steer-profile-')), mock = await mkdtemp(join(TMP, 'e2e-steer-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: { [lead.name]: [[{ say: FIRST }, { tool: 'use_app', args: { app: 'Pantry', goal: GOALS[0] } }, { tool: 'use_app', args: { app: 'Pantry', goal: GOALS[1] } }, { say: ANSWER }]] } }))
  await writeFile(join(mock, 'default.json'), JSON.stringify(PLAN))
  const desk = join(mock, 'desk.apps')
  await writeFile(desk, JSON.stringify(APPS))
  app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_TEST_DESK: desk, ENGRAM_TEST_MOCK_GAP_MS: '1500',
    ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(app)
  const room = list.locator('[data-testid=main-room]')
  const input = room.getByTestId('bots-input')
  await expect(input).toBeVisible()
  await input.fill(ASK)
  await input.press('Enter')
  await expect.poll(async () => (await useApp(paths)).filter(entry => entry.kind === 'step').length, { timeout: 30_000 }).toBe(1)
  await input.fill(STEER)
  const sent = Date.now()
  await input.press('Enter')
  await expect.poll(async () => (await useApp(paths)).filter(entry => entry.kind === 'result').length, { timeout: 30_000 }).toBe(2)
  const entries = await useApp(paths)
  const steps = entries.filter(entry => entry.kind === 'step'), results = entries.filter(entry => entry.kind === 'result')
  expect(steps.map(entry => entry.detail)).toEqual(['Pantry', 'Pantry'])
  expect(results.map(entry => (JSON.parse(entry.detail!) as { status: string }).status)).toEqual(['interrupted', 'done'])
  const stopped = Date.parse(results[0]!.at), restarted = Date.parse(steps[1]!.at)
  expect(stopped).toBeLessThanOrEqual(restarted)
  test.info().annotations.push({ type: 'restart-ms', description: JSON.stringify({ messageToInterrupted: stopped - sent, interruptedToRestart: restarted - stopped, rerun: (JSON.parse(results[1]!.detail!) as { tiers: { ms: number } }).tiers.ms }) })
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${ASK}`, `봇:${FIRST}`, `나:${STEER}`, `봇:${ANSWER}`])
  const stored = async (role: string) => (await readBotTranscript(paths, lead.id)).filter(turn => !turn.progress && turn.role === role).map(turn => turn.text)
  await expect.poll(() => stored('user'), { timeout: 20_000 }).toEqual([ASK, STEER])
  await expect.poll(() => stored('assistant'), { timeout: 20_000 }).toEqual([FIRST, ANSWER])
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
  await expect(room.locator('[role=alert]')).toHaveCount(0)
})
