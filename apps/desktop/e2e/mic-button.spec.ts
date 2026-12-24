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

let app: ElectronApplication | undefined
const dirs: string[] = []

async function appSteps(paths: VaultPaths): Promise<number> {
  const dir = auditDir(paths)
  const files = await readdir(dir).catch(() => [] as string[])
  const lines = (await Promise.all(files.filter(file => file.endsWith('.jsonl')).map(file => readFile(join(dir, file), 'utf8')))).join('\n')
  return lines.split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind: string; tool?: string; detail?: string }).filter(entry => entry.kind === 'step' && (entry.tool === 'use_app' || entry.detail?.startsWith('use_app'))).length
}

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function launch(speech: string, script: (lead: string) => unknown, extra: Record<string, string> = {}, seed?: (paths: VaultPaths, mock: string) => Promise<Record<string, string>>) {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-mic-')), profile = await mkdtemp(join(TMP, 'e2e-mic-profile-')), mock = await mkdtemp(join(TMP, 'e2e-mic-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: script(lead.name) }))
  const seeded = seed ? await seed(paths, mock) : {}
  app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock,
    ENGRAM_TEST_SPEECH: speech, ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ...extra, ...seeded,
  } })
  const room = (await listWindow(app)).locator('[data-testid=main-room]')
  const speak = (event: Record<string, unknown>) => app!.evaluate((_, { room, event }) => (globalThis as unknown as { __engramSpeech(room: string, event: unknown): void }).__engramSpeech(room, event), { room: lead.id, event })
  return { paths, lead, room, input: room.getByTestId('bots-input'), mic: room.getByTestId('bots-input-mic'), speak }
}

test('the mic button is not in the input row when this computer cannot recognize speech', async () => {
  const { room, input, mic } = await launch('unavailable', () => ({}))
  await expect(input).toBeVisible()
  await expect(room.getByTestId('bots-input-add')).toBeVisible()
  await expect(mic).toHaveCount(0)
})

test('when speech still has to be fetched the mic button reads the same percentage as the pill, and listens by itself when it is there', async () => {
  const { mic } = await launch('download', () => ({}))
  await mic.click()
  await expect(mic).toHaveAttribute('aria-busy', 'true')
  const fetched = async (fraction: number) => {
    await expect.poll(() => app!.evaluate(() => typeof (globalThis as { __engramSpeechFetch?: unknown }).__engramSpeechFetch)).toBe('function')
    await app!.evaluate((_, asset) => (globalThis as unknown as { __engramSpeechFetch(asset: number): void }).__engramSpeechFetch(asset), fraction)
  }
  await fetched(0.62)
  await expect(mic).toHaveAttribute('title', '말 알아듣는 기능을 받는 중이에요 62%')
  await fetched(1)
  await expect(mic).toHaveAttribute('aria-pressed', 'true')
  await expect(mic).toHaveAttribute('aria-label', '그만 듣기')
})

test('while listening the words heard so far show in the input, the final is sent as the person\'s message, and listening ends by itself after the final', async () => {
  const SAID = '내일 오전 회의 시간 정리해 줘'
  const REPLY = '내일 오전 회의는 10시예요.'
  const { paths, lead, room, input, mic, speak } = await launch('ready', name => ({ [name]: [[{ say: REPLY }]] }))
  await expect(mic).toBeVisible()
  await expect(mic).toHaveAttribute('aria-label', '말로 메시지 보내기')
  await input.fill('적다 만 말')
  await mic.click()
  await expect(mic).toHaveAttribute('aria-pressed', 'true')
  await expect(mic).toHaveAttribute('aria-label', '그만 듣기')
  await speak({ onset: true })
  await speak({ final: false, text: '내일 오전 회의' })
  await expect(input).toHaveValue('내일 오전 회의')
  await expect(input).toHaveAttribute('readonly', '')
  expect((await readBotTranscript(paths, lead.id)).filter(turn => turn.role === 'user')).toEqual([])
  await speak({ final: true, text: SAID })
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${SAID}`, `봇:${REPLY}`])
  await expect(mic).toHaveAttribute('aria-pressed', 'false', { timeout: 5_000 })
  await expect(input).not.toHaveAttribute('readonly', '')
  await expect(input).toHaveValue('적다 만 말')
  await mic.click()
  await expect(mic).toHaveAttribute('aria-pressed', 'true')
  await input.press('Escape')
  await expect(mic).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(async () => (await readBotTranscript(paths, lead.id)).filter(turn => !turn.progress).map(turn => `${turn.role}:${turn.text}`), { timeout: 20_000 }).toEqual([`user:${SAID}`, `assistant:${REPLY}`])
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
})

test('a stop word said into the mic while the lead works takes the exact stop path', async () => {
  const ASK = '팬트리 앱 목록에 우유 적어줘'
  const FIRST = '팬트리 앱 목록부터 열게요.'
  const { paths, room, input, mic, speak } = await launch('ready', name => ({ [name]: [[{ say: FIRST }, { tool: 'use_app', args: { app: 'Pantry', goal: 'Write milk in the Pantry list' } }, { say: '적었어요.' }]] }), { ENGRAM_TEST_MOCK_GAP_MS: '1500' }, async (_paths, mock) => {
    await writeFile(join(mock, 'default.json'), JSON.stringify({ say: null, vision: false, done: true, actions: [] }))
    const desk = join(mock, 'desk.apps')
    await writeFile(desk, JSON.stringify([{ name: 'Pantry', controls: [{ name: 'List', type: 'TextArea', set: true }] }]))
    return { ENGRAM_TEST_DESK: desk }
  })
  await input.fill(ASK)
  await input.press('Enter')
  await mic.click()
  await expect(mic).toHaveAttribute('aria-pressed', 'true')
  await speak({ final: false, text: '멈' })
  await expect(input).toHaveValue('멈')
  await expect.poll(() => appSteps(paths), { timeout: 30_000 }).toBe(1)
  await speak({ final: true, text: '멈춰.' })
  await expect.poll(() => visibleRows(room), { timeout: 10_000 }).toEqual([`나:${ASK}`, `봇:${FIRST}`, '나:멈춰.', '봇:멈췄어요.'])
  await expect(mic).toHaveAttribute('aria-pressed', 'false', { timeout: 5_000 })
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
  await expect(room.locator('[role=alert]')).toHaveCount(0)
})

test('a draft Enter could not send while listening still sends by Enter and by the send button once listening stops with nothing heard', async () => {
  const DRAFT = '오늘 저녁 메뉴 하나만 골라줘'
  const LATER = '내일 점심도 하나 골라줘'
  const { paths, lead, room, input, mic } = await launch('ready', name => ({ [name]: [[{ say: '김치찌개 어때요?' }], [{ say: '내일은 비빔밥이요.' }]] }))
  await input.fill(DRAFT)
  await mic.click()
  await expect(mic).toHaveAttribute('aria-pressed', 'true')
  await input.press('Enter')
  await mic.click()
  await expect(mic).toHaveAttribute('aria-pressed', 'false')
  await expect(input).toHaveValue(DRAFT)
  expect((await readBotTranscript(paths, lead.id)).filter(turn => turn.role === 'user')).toEqual([])
  await input.press('Enter')
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${DRAFT}`, '봇:김치찌개 어때요?'])
  await input.fill(LATER)
  await mic.click()
  await expect(mic).toHaveAttribute('aria-pressed', 'true')
  await input.press('Enter')
  await mic.click()
  await expect(mic).toHaveAttribute('aria-pressed', 'false')
  await room.getByTestId('bots-input-send').click()
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${DRAFT}`, '봇:김치찌개 어때요?', `나:${LATER}`, '봇:내일은 비빔밥이요.'])
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
})

test('Backspace and Delete beside a called name change nothing while listening, neither the draft nor the words heard', async () => {
  const DRAFT = '@다온'
  const { room, input, mic, speak } = await launch('ready', () => ({}), {}, async paths => { await createBot(paths, { name: '다온' }); return {} })
  await input.fill(DRAFT)
  await expect(room.getByTestId('bots-input-chips').getByTestId('mention-chip')).toHaveText(DRAFT)
  await mic.click()
  await expect(mic).toHaveAttribute('aria-pressed', 'true')
  await input.press('End')
  await input.press('Backspace')
  await expect(input).toHaveValue(DRAFT)
  await speak({ final: false, text: '@다온 화분에 물 줬어?' })
  await expect(input).toHaveValue('@다온 화분에 물 줬어?')
  await input.press('Home')
  await input.press('Delete')
  await expect(input).toHaveValue('@다온 화분에 물 줬어?')
  await mic.click()
  await expect(mic).toHaveAttribute('aria-pressed', 'false')
  await expect(input).toHaveValue(DRAFT)
  await input.press('End')
  await input.press('Backspace')
  await expect(input).toHaveValue('')
})
