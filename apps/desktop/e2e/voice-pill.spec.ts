import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault, loadBots, readBotTranscript, resetBotsToV2, type VaultPaths } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'

const TMP = join(fileURLToPath(new URL('../../../tmp', import.meta.url)))
const MAIN = fileURLToPath(new URL('../out/main/index.js', import.meta.url))

let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function launch(script: (lead: string) => unknown, extra: Record<string, string> = {}, seed?: (paths: VaultPaths, mock: string) => Promise<Record<string, string>>) {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-pill-')), profile = await mkdtemp(join(TMP, 'e2e-pill-profile-')), mock = await mkdtemp(join(TMP, 'e2e-pill-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: script(lead.name) }))
  const seeded = seed ? await seed(paths, mock) : {}
  const live = app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock,
    ENGRAM_TEST_SPEECH: 'ready', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ...extra, ...seeded,
  } })
  const list = await listWindow(live)
  const speak = (event: Record<string, unknown>) => live.evaluate((_, { room, event }) => (globalThis as unknown as { __engramSpeech(room: string, event: unknown): void }).__engramSpeech(room, event), { room: lead.id, event })
  const windows = () => live.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => `${window.webContents.getURL().split('#')[1] ?? ''}:${window.isVisible()}:${window.isFocused()}`).sort())
  const shown = () => live.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('#voice'))?.isVisible() ?? false)
  const pill = async (): Promise<Page> => {
    await expect.poll(shown).toBe(true)
    const page = live.windows().find(window => window.url().endsWith('#voice'))!
    await expect(page.getByTestId('voice-pill')).toBeVisible()
    return page
  }
  const said = async () => (await readBotTranscript(paths, lead.id)).filter(turn => !turn.progress).map(turn => `${turn.role}:${turn.text}`)
  return { paths, lead, list, speak, windows, shown, pill, said }
}

test('the shortcut\'s toggle shows the pill listening with no room window raised, the words heard show on it, the final goes to the primary bot and the answer\'s first lines come back on the pill', async () => {
  const SAID = '모레 저녁 약속 장소가 어디였지'
  const REPLY = '모레 저녁은 합정역 근처 식당이에요.\n7시에 만나기로 했어요.\n예약은 네 명으로 돼 있어요.'
  const { lead, list, speak, windows, shown, pill, said } = await launch(name => ({ [name]: [[{ say: REPLY }]] }))
  const before = await windows()
  await list.evaluate(() => window.engram.toggleVoice())
  const page = await pill()
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'listening')
  await expect(page.getByTestId('voice-line')).toHaveText('듣고 있어요')
  await expect(page.locator('.voice-row .avatar')).toHaveCount(1)
  await expect(page.getByRole('button')).toHaveCount(2)
  await expect(page.getByTestId('voice-input')).toHaveAttribute('placeholder', '말하거나 입력하세요')
  expect(await windows()).toEqual([...before.filter(one => !one.startsWith('voice:')), 'voice:true:false'].sort())
  await expect(list.getByTestId('bots-input-mic')).toHaveAttribute('aria-pressed', 'false')
  await speak({ onset: true })
  await speak({ final: false, text: '모레 저녁 약속' })
  await expect(page.getByTestId('voice-heard')).toHaveText('모레 저녁 약속')
  await expect(list.getByTestId('bots-input')).toHaveValue('')
  expect(await said()).toEqual([])
  await speak({ final: true, text: SAID })
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'answer', { timeout: 30_000 })
  await expect(page.getByTestId('voice-line')).toContainText('모레 저녁은 합정역 근처 식당이에요.')
  const line = (await page.getByTestId('voice-line').boundingBox())!
  expect(line.height).toBeLessThanOrEqual(46)
  await expect.poll(said, { timeout: 20_000 }).toEqual([`user:${SAID}`, `assistant:${REPLY}`])
  expect((await windows()).filter(one => one.startsWith('room/'))).toEqual(before.filter(one => one.startsWith('room/')))
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'answer')
  expect(await shown()).toBe(true)
  await page.getByTestId('voice-line').click()
  await expect.poll(async () => (await windows()).some(one => one.startsWith(`room/${encodeURIComponent(lead.id)}:`))).toBe(true)
  await list.evaluate(() => window.engram.toggleVoice())
  await expect.poll(shown).toBe(false)
  expect(await list.evaluate(() => window.engram.voiceState())).toEqual({ room: null, listening: false, setup: null })
})

test('the list button opens and closes the same pill, and words typed into it are sent like spoken ones', async () => {
  const TYPED = '냉장고에 남은 재료로 뭐 해 먹지'
  const REPLY = '달걀이랑 파가 있으니 볶음밥이 좋겠어요.'
  const { list, shown, pill, said } = await launch(name => ({ [name]: [[{ say: REPLY }]] }))
  const button = list.getByTestId('list-voice')
  await expect(button).toHaveAttribute('aria-label', '말로 시키기')
  const foot = await list.locator('.list-foot > *').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')))
  expect(foot).toEqual(['list-me', 'list-voice', 'list-settings'])
  await button.click()
  const page = await pill()
  await button.click()
  await expect.poll(shown).toBe(false)
  await button.click()
  await expect.poll(shown).toBe(true)
  expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.webContents.getURL().endsWith('#voice')).length)).toBe(1)
  await page.getByTestId('voice-input').fill(TYPED)
  await page.getByTestId('voice-input').press('Enter')
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'answer', { timeout: 30_000 })
  await expect(page.getByTestId('voice-line')).toHaveText(REPLY)
  await expect(page.getByTestId('voice-input')).toHaveValue('')
  await expect.poll(said, { timeout: 20_000 }).toEqual([`user:${TYPED}`, `assistant:${REPLY}`])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('the pill shows the first sentence and then the step while the bot works, and its stop button leaves the one stop line on the pill and in the room', async () => {
  const SAID = '찬장 앱 목록에 간장 적어 줘'
  const FIRST = '찬장 앱 목록부터 열게요.'
  const { list, speak, shown, pill, said } = await launch(name => ({ [name]: [[{ say: FIRST }, { tool: 'use_app', args: { app: 'Cupboard', goal: 'Write soy sauce in the Cupboard list' } }, { say: '적었어요.' }]] }), { ENGRAM_TEST_MOCK_GAP_MS: '2500' }, async (_paths, mock) => {
    await writeFile(join(mock, 'default.json'), JSON.stringify({ say: null, vision: false, done: true, actions: [] }))
    const desk = join(mock, 'desk.apps')
    await writeFile(desk, JSON.stringify([{ name: 'Cupboard', controls: [{ name: 'List', type: 'TextArea', set: true }] }]))
    return { ENGRAM_TEST_DESK: desk }
  })
  await list.evaluate(() => window.engram.toggleVoice())
  const page = await pill()
  await speak({ final: true, text: SAID })
  const states: string[] = []
  await expect.poll(async () => { const state = await page.getByTestId('voice-pill').getAttribute('data-state'); if (state && states.at(-1) !== state) states.push(state); return states.includes('first') || states.includes('step') }, { timeout: 30_000, intervals: [50] }).toBe(true)
  await page.getByTestId('voice-stop').click()
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'stopped', { timeout: 5_000 })
  await expect(page.getByTestId('voice-line')).toHaveText('멈췄어요.')
  await expect.poll(said, { timeout: 10_000 }).toEqual([`user:${SAID}`, `assistant:${FIRST}`, 'assistant:멈췄어요.'])
  expect(await shown()).toBe(true)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await list.evaluate(() => window.engram.chatActive())).toEqual([])
})

test('a stop word said to the pill while the bot works takes the exact stop path and the pill reads the stop line', async () => {
  const SAID = '찬장 앱 목록에 식초 적어 줘'
  const FIRST = '찬장 앱 목록부터 열게요.'
  const { list, speak, pill, said } = await launch(name => ({ [name]: [[{ say: FIRST }, { tool: 'use_app', args: { app: 'Cupboard', goal: 'Write vinegar in the Cupboard list' } }, { say: '적었어요.' }]] }), { ENGRAM_TEST_MOCK_GAP_MS: '2500' }, async (_paths, mock) => {
    await writeFile(join(mock, 'default.json'), JSON.stringify({ say: null, vision: false, done: true, actions: [] }))
    const desk = join(mock, 'desk.apps')
    await writeFile(desk, JSON.stringify([{ name: 'Cupboard', controls: [{ name: 'List', type: 'TextArea', set: true }] }]))
    return { ENGRAM_TEST_DESK: desk }
  })
  await list.evaluate(() => window.engram.toggleVoice())
  const page = await pill()
  await speak({ final: true, text: SAID })
  await expect.poll(said, { timeout: 30_000 }).toEqual([`user:${SAID}`, `assistant:${FIRST}`])
  await speak({ final: true, text: '그만.' })
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'stopped', { timeout: 5_000 })
  await expect(page.getByTestId('voice-line')).toHaveText('멈췄어요.')
  await expect.poll(said, { timeout: 10_000 }).toEqual([`user:${SAID}`, `assistant:${FIRST}`, 'user:그만.', 'assistant:멈췄어요.'])
})
