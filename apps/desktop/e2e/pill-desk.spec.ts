import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { auditDir, initVault, loadBots, readBotTranscript, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'

const TMP = join(fileURLToPath(new URL('../../../tmp', import.meta.url)))
const MAIN = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const SLOW_MS = 250
const APPS = [{ name: 'Cupboard', front: true, slowMs: SLOW_MS, controls: [{ name: 'List', type: 'TextArea', set: true }, { name: 'Note', type: 'TextArea', set: true }, { name: 'Send', type: 'Button', press: true }] }]
const step = (over: Record<string, unknown>) => ({ do: 'wait', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, ...over })
const BATCH = { say: null, vision: false, done: false, actions: [step({ do: 'set', id: 'c1', text: '들기름', reader: 'app' }), step({ do: 'set', name: 'Note', role: 'TextArea', text: '두 병', reader: 'app' }), step({})] }
const SEND = { say: null, vision: false, done: false, actions: [step({ do: 'set', id: 'c2', text: '배 두 상자', reader: 'app' }), step({ do: 'press', name: 'Send', role: 'Button' })] }
const CHAT = { say: null, vision: false, done: false, actions: [step({ do: 'chat' })] }
const TYPING = 'Cupboard에서 입력하는 중', READING = 'Cupboard 읽는 중'

interface Acted { at: number; do: string; app: string; control?: string; text?: string }
interface Entry { at: string; kind: string; tool?: string; detail?: string }

let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function launch(plan: unknown, ...turns: unknown[][]) {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-pilldesk-')), profile = await mkdtemp(join(TMP, 'e2e-pilldesk-profile-')), mock = await mkdtemp(join(TMP, 'e2e-pilldesk-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: { [lead.name]: turns } }))
  await writeFile(join(mock, 'default.json'), JSON.stringify(plan))
  const desk = join(mock, 'desk.apps'), log = join(mock, 'desk.log')
  await writeFile(desk, JSON.stringify(APPS))
  const live = app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_TEST_DESK: desk, ENGRAM_TEST_DESK_LOG: log,
    ENGRAM_TEST_SPEECH: 'ready', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(live)
  const speak = (event: Record<string, unknown>) => live.evaluate((_, { room, event }) => (globalThis as unknown as { __engramSpeech(room: string, event: unknown): void }).__engramSpeech(room, event), { room: lead.id, event })
  await list.evaluate(() => window.engram.toggleVoice())
  await expect.poll(() => live.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('#voice'))?.isVisible() ?? false)).toBe(true)
  const page = live.windows().find(window => window.url().endsWith('#voice'))!
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'listening')
  await page.evaluate(() => {
    const seen: string[] = [], line = document.querySelector('[data-testid=voice-line]')!
    const note = (): void => { const text = line.textContent ?? ''; if (seen.at(-1) !== text) seen.push(text) }
    new MutationObserver(note).observe(line, { childList: true, characterData: true, subtree: true })
    Object.assign(window, { __lines: seen })
  })
  const lines = () => page.evaluate(() => (window as unknown as { __lines: string[] }).__lines)
  const acted = async (): Promise<Acted[]> => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line) as Acted)
  const said = async () => (await readBotTranscript(paths, lead.id)).filter(turn => !turn.progress).map(turn => `${turn.role}:${turn.text}`)
  const results = async (): Promise<string[]> => {
    const dir = auditDir(paths), files = await readdir(dir).catch(() => [] as string[])
    const entries = (await Promise.all(files.filter(file => file.endsWith('.jsonl')).map(file => readFile(join(dir, file), 'utf8')))).join('\n').split('\n').filter(Boolean).map(line => JSON.parse(line) as Entry)
    return entries.filter(entry => entry.kind === 'result' && entry.tool === 'use_app').sort((a, b) => a.at.localeCompare(b.at)).map(entry => (JSON.parse(entry.detail!) as { status: string }).status)
  }
  return { list, page, speak, lines, acted, said, results }
}

const useApp = (goal: string) => ({ tool: 'use_app', args: { app: 'Cupboard', goal } })
const stopped = async (page: Page) => {
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'stopped', { timeout: 5_000 })
  await expect(page.getByTestId('voice-line')).toHaveText('멈췄어요.')
}

test('a pill request runs a batch of three actions in the app and the pill line shows each kind of step as it starts, then the answer', async () => {
  const SAID = '찬장 앱 목록에 들기름 두 병 적어 줘', ANSWER = '찬장 목록에 들기름 두 병 적었어요.'
  const { page, speak, lines, acted, said, results } = await launch(BATCH, [{ say: ANSWER }])
  await speak({ final: true, text: SAID })
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'answer', { timeout: 60_000 })
  await expect(page.getByTestId('voice-line')).toHaveText(ANSWER)
  const seen = await lines()
  expect(seen).toContain(TYPING)
  expect(seen.indexOf(READING)).toBeGreaterThan(seen.indexOf(TYPING))
  expect(seen.filter(text => /search|app_|desk_|use_app/.test(text))).toEqual([])
  const log = await acted()
  expect(log.slice(0, 2).map(one => `${one.do} ${one.control} ${one.text}`)).toEqual(['set List 들기름', 'set Note 두 병'])
  expect(log[1]!.at - log[0]!.at).toBeLessThan(SLOW_MS + 450)
  await expect.poll(said, { timeout: 20_000 }).toEqual([`user:${SAID}`, `assistant:${ANSWER}`])
  expect(await results()).toEqual(['out_of_budget'])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a pill request that is not app work reaches the primary bot once: nothing is done in an app, and the room holds the request and one answer', async () => {
  const SAID = '보름달은 며칠마다 떠', ANSWER = '29.5일쯤마다 떠요.'
  const { page, speak, acted, said, results } = await launch(CHAT, [{ say: ANSWER }], [{ say: '한 번 더 답했어요.' }])
  await speak({ final: true, text: SAID })
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'answer', { timeout: 30_000 })
  await expect(page.getByTestId('voice-line')).toHaveText(ANSWER)
  await expect.poll(said, { timeout: 20_000 }).toEqual([`user:${SAID}`, `assistant:${ANSWER}`])
  await page.waitForTimeout(1500)
  await expect.poll(said).toEqual([`user:${SAID}`, `assistant:${ANSWER}`])
  expect(await acted()).toEqual([])
  expect(await results()).toEqual(['blocked'])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a sound with no words only pauses the app work: nothing is done for a second and a half, then it goes on', async () => {
  const { page, speak, acted, results } = await launch(BATCH, [{ say: '적었어요.' }])
  await speak({ final: true, text: '찬장 앱 목록에 참기름 적어 줘' })
  await expect.poll(async () => (await acted()).length, { timeout: 30_000, intervals: [20] }).toBeGreaterThan(0)
  const heard = Date.now()
  await speak({ onset: true })
  await expect.poll(async () => (await acted()).filter(one => one.at > heard + SLOW_MS + 300).length, { timeout: 20_000, intervals: [50] }).toBeGreaterThan(0)
  const log = await acted()
  const before = log.filter(one => one.at <= heard + SLOW_MS + 300), after = log.filter(one => one.at > heard + SLOW_MS + 300)
  expect(before.filter(one => one.at > heard).length).toBeLessThanOrEqual(1)
  expect(after[0]!.at - heard).toBeGreaterThanOrEqual(1500)
  expect(after[0]!.at - heard).toBeLessThan(1500 + SLOW_MS + 900)
  expect(await results()).toEqual([])
  await page.getByTestId('voice-stop').click()
  await stopped(page)
})

test('words said while the app work runs end that run and the new request\'s actions run', async () => {
  const SAID = '찬장 앱 목록에 올리브유 적어 줘', STEER = '아 올리브유 말고 포도씨유로 적어 줘', ANSWER = '포도씨유로 적었어요.'
  const { page, speak, acted, said, results } = await launch(BATCH, [useApp('Write olive oil in the Cupboard list'), useApp('Write grapeseed oil instead in the Cupboard list'), { say: ANSWER }])
  await speak({ final: true, text: SAID })
  await expect.poll(async () => (await acted()).length, { timeout: 30_000, intervals: [20] }).toBeGreaterThan(0)
  const heard = Date.now()
  await speak({ onset: true })
  await speak({ final: false, text: '아 올리브유 말고' })
  await expect.poll(async () => (await results())[0], { timeout: 10_000, intervals: [50] }).toBe('interrupted')
  expect((await acted()).filter(one => one.at > heard + SLOW_MS + 300)).toEqual([])
  await expect.poll(async () => (await said()).filter(turn => turn.startsWith('user:'))).toEqual([`user:${SAID}`])
  const steered = Date.now()
  await speak({ final: true, text: STEER })
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'answer', { timeout: 60_000 })
  await expect(page.getByTestId('voice-line')).toHaveText(ANSWER)
  expect((await acted()).filter(one => one.at > steered).length).toBeGreaterThan(0)
  expect((await results()).length).toBe(3)
  await expect.poll(said, { timeout: 20_000 }).toEqual([`user:${SAID}`, `user:${STEER}`, `assistant:${ANSWER}`])
})

test('Esc while the app work runs gives the one stop line on the pill and in the room, and no action reaches the app after it', async () => {
  const SAID = '찬장 앱 목록에 카놀라유 적어 줘'
  const { list, page, speak, acted, said } = await launch(BATCH, [{ say: '적었어요.' }])
  await speak({ final: true, text: SAID })
  await expect.poll(async () => (await acted()).length, { timeout: 30_000, intervals: [20] }).toBeGreaterThan(1)
  const pressed = Date.now()
  await page.getByTestId('voice-input').press('Escape')
  await stopped(page)
  await expect.poll(said, { timeout: 10_000 }).toEqual([`user:${SAID}`, 'assistant:멈췄어요.'])
  await page.waitForTimeout(1500)
  expect((await acted()).filter(one => one.at > pressed + 300)).toEqual([])
  expect(await list.evaluate(() => window.engram.chatActive())).toEqual([])
  expect(await list.evaluate(() => window.engram.voiceState())).toMatchObject({ listening: false })
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('the card for a send is on the pill with the room card\'s words, one click there answers it, and the room row reads allowed', async () => {
  const { list, page, speak, acted } = await launch(SEND, [{ say: '보냈어요.' }])
  const room = list.locator('[data-testid=main-room]')
  await speak({ final: true, text: '찬장 앱 메모에 배 두 상자 적어서 보내 줘' })
  const onPill = page.getByTestId('task-approvals'), inRoom = room.getByTestId('task-approvals')
  await expect(onPill).toBeVisible({ timeout: 30_000 })
  await expect(inRoom).toBeVisible()
  const words = (await inRoom.locator('.decision-card-title').textContent())!
  expect(words).toContain('Cupboard')
  expect(words).toContain('배 두 상자')
  await expect(onPill.locator('.decision-card-title')).toHaveText(words)
  expect(await onPill.locator('button').allTextContents()).toEqual(await inRoom.locator('button').allTextContents())
  expect((await acted()).filter(one => one.do === 'press')).toEqual([])
  await onPill.locator('button.primary').click()
  await expect.poll(async () => (await acted()).filter(one => one.do === 'press').map(one => one.control), { timeout: 10_000 }).toContain('Send')
  const row = room.locator('.card-line[data-fate=approved]').first()
  await expect(row).toContainText('허용함')
  await expect(row).toContainText('배 두 상자')
  await page.getByTestId('voice-stop').click()
  await stopped(page)
})

test('a spoken yes never answers the card: the send is not done, the words go to the bot as a message, and the stop button closes the card', async () => {
  const YES = '응 보내'
  const { list, page, speak, acted, said } = await launch(SEND, [{ say: '알겠어요.' }])
  const room = list.locator('[data-testid=main-room]')
  await speak({ final: true, text: '찬장 앱 메모에 자두 두 상자 적어서 보내 줘' })
  await expect(page.getByTestId('task-approvals')).toBeVisible({ timeout: 30_000 })
  await speak({ onset: true })
  await speak({ final: false, text: '응' })
  await speak({ final: true, text: YES })
  await expect.poll(async () => (await said()).filter(turn => turn.startsWith('user:')).at(-1), { timeout: 20_000 }).toBe(`user:${YES}`)
  await page.waitForTimeout(1500)
  expect((await acted()).filter(one => one.do === 'press')).toEqual([])
  await expect(room.locator('.card-line[data-fate=approved]')).toHaveCount(0)
  await expect(page.getByTestId('task-approvals').locator('button.primary')).toBeEnabled()
  await page.getByTestId('voice-stop').click()
  await stopped(page)
  await expect(page.getByTestId('task-approvals')).toHaveCount(0)
  expect((await acted()).filter(one => one.do === 'press')).toEqual([])
})
