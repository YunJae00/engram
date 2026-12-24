import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault, loadBots, readBotTranscript, resetBotsToV2 } from 'core'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, openSettings, windowPng } from './navigation.js'
import { listWindow } from './room-window.mjs'

const TMP = join(fileURLToPath(new URL('../../../tmp', import.meta.url)))
const MAIN = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const SHOTS = '/tmp/n158-c4'

let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function launch(speech: 'ready' | 'download', reply = '네, 적어 뒀어요.') {
  await mkdir(TMP, { recursive: true })
  await mkdir(SHOTS, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-setup-')), profile = await mkdtemp(join(TMP, 'e2e-setup-profile-')), mock = await mkdtemp(join(TMP, 'e2e-setup-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: { [lead.name]: [[{ say: reply }]] } }))
  const live = app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock,
    ENGRAM_TEST_SPEECH: speech, ENGRAM_TEST_PERMISSIONS: '1', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(live)
  const pill = async (): Promise<Page> => {
    await expect.poll(() => live.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('#voice'))?.isVisible() ?? false)).toBe(true)
    const page = live.windows().find(window => window.url().endsWith('#voice'))!
    await expect(page.getByTestId('voice-pill')).toBeVisible()
    return page
  }
  const allowed = (state: Record<string, boolean>) => live.evaluate((_, next) => { Object.assign(globalThis, { __engramPermissionState: next }) }, state)
  const fetched = async (fraction: number) => {
    await expect.poll(() => live.evaluate(() => typeof (globalThis as { __engramSpeechFetch?: unknown }).__engramSpeechFetch)).toBe('function')
    await live.evaluate((_, asset) => (globalThis as unknown as { __engramSpeechFetch(asset: number): void }).__engramSpeechFetch(asset), fraction)
  }
  const said = async () => (await readBotTranscript(paths, lead.id)).filter(turn => !turn.progress).map(turn => `${turn.role}:${turn.text}`)
  return { live, list, pill, allowed, fetched, said, profile }
}

test('the first press fetches speech with a percentage on the pill, what is typed meanwhile is sent once, and listening starts by itself when it is ready', async () => {
  const TYPED = '주말에 볼 전시 두 개만 적어 둬'
  const { live, list, pill, fetched, said } = await launch('download')
  await list.evaluate(() => window.engram.toggleVoice())
  const page = await pill()
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-setup', 'speech')
  await expect(page.getByTestId('voice-fix')).toHaveCount(0)
  await fetched(0.4)
  await expect(page.getByTestId('voice-line')).toHaveText('말 알아듣는 기능을 받는 중이에요 40%')
  await windowPng(live, page, join(SHOTS, 'pill-speech-download.png'))
  await page.getByTestId('voice-input').fill(TYPED)
  await page.getByTestId('voice-input').press('Enter')
  await expect.poll(said, { timeout: 30_000 }).toEqual([`user:${TYPED}`, 'assistant:네, 적어 뒀어요.'])
  await fetched(0.83)
  await fetched(1)
  await expect(page.getByTestId('voice-pill')).not.toHaveAttribute('data-setup', 'speech')
  await expect.poll(() => page.evaluate(() => window.engram.voiceState().then(state => state.listening))).toBe(true)
  await expect(page.getByTestId('voice-error')).toHaveCount(0)
  await expect.poll(said).toEqual([`user:${TYPED}`, 'assistant:네, 적어 뒀어요.'])
})

test('a refused microphone shows one line and the button that opens its pane, and listening starts by itself once it is allowed', async () => {
  const { live, list, pill, allowed } = await launch('ready')
  await allowed({ microphone: false })
  await list.evaluate(() => window.engram.toggleVoice())
  const page = await pill()
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-setup', 'permission')
  await expect(page.getByTestId('voice-line')).toHaveText('마이크를 쓸 수 있게 허용해 주세요.')
  await expect(page.getByTestId('voice-fix')).toHaveText('설정 열기')
  await windowPng(live, page, join(SHOTS, 'pill-microphone.png'))
  await allowed({ microphone: true })
  await expect(page.getByTestId('voice-pill')).toHaveAttribute('data-state', 'listening', { timeout: 10_000 })
  await expect(page.getByTestId('voice-line')).toHaveText('듣고 있어요')
  await expect(page.getByTestId('voice-fix')).toHaveCount(0)
  await windowPng(live, page, join(SHOTS, 'pill-listening.png'))
})

test('Settings shows what is missing with its button, the shortcut, and the decision model form whose errors are plain Korean and whose key is never shown again', async () => {
  let accept = false
  const gateway = createServer((request, response) => {
    request.resume()
    if (!accept) { response.writeHead(401).end('{}'); return }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: 'OK' }] }))
  })
  await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve))
  const address = gateway.address()
  if (!address || typeof address === 'string') throw new Error('The owned gateway did not open')
  try {
    const { live, allowed, profile } = await launch('ready')
    await allowed({ accessibility: false })
    const page = await openSettings(live)
    const group = page.getByTestId('settings-voice')
    await expect(group.getByRole('heading')).toHaveText('컴퓨터 사용')
    await expect(group.getByTestId('settings-voice-status')).toContainText("'손쉬운 사용'을 켜 주시면 이어서 할게요.")
    await expect(group.getByTestId('settings-voice-fix')).toHaveText('설정 열기')
    await allowed({ accessibility: true })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(group.getByTestId('settings-voice-status')).toContainText('준비됐어요')
    await expect(group.getByTestId('settings-voice-fix')).toHaveCount(0)
    await expect(group.getByTestId('settings-shortcut')).toContainText('어디서나 말로 시키기')
    const form = group.getByTestId('key-connection-hands')
    await expect(form).toContainText('판단 모델')
    await expect(form).toContainText('기본')
    await group.getByTestId('key-connection-hands-open').click()
    await group.getByTestId('key-connection-hands-test').click()
    await expect(form.getByRole('alert')).toHaveText('주소는 https://로 시작해야 해요. http는 localhost만 돼요.')
    await group.getByTestId('key-connection-hands-url').fill(`http://127.0.0.1:${address.port}`)
    await group.getByTestId('key-connection-hands-key').fill('sk-own-planner-7f3q')
    await group.getByTestId('key-connection-hands-model').fill('own-planner')
    await group.getByTestId('key-connection-hands-test').click()
    await expect(form.getByRole('alert')).toHaveText('이 주소가 키를 받아 주지 않았어요.')
    await windowPng(live, group, join(SHOTS, 'settings-computer-use-bad-key.png'))
    accept = true
    await group.getByTestId('key-connection-hands-test').click()
    await expect(group.getByTestId('key-connection-hands-answered')).toHaveText('응답했어요')
    await expect(form.getByRole('alert')).toHaveCount(0)
    await expect(readFile(join(profile, 'connections.json'), 'utf8')).rejects.toThrow()
    await group.getByTestId('key-connection-hands-save').click()
    await expect(form).toContainText('직접 연결')
    await expect(form).toContainText('키 …7f3q')
    await expect(form).not.toContainText('sk-own-planner')
    await windowPng(live, group, join(SHOTS, 'settings-computer-use.png'))
    const stored = await readFile(join(profile, 'connections.json'), 'utf8')
    expect(stored).not.toContain('sk-own-planner-7f3q')
    expect(JSON.parse(stored).hands).toMatchObject({ encrypted: true, wire: 'claude', model: 'own-planner' })
    expect(JSON.stringify(await page.evaluate(() => window.engram.brainConnectionGet('hands')))).not.toContain('sk-own-planner')
    await group.getByTestId('key-connection-hands-remove').click()
    await expect(form).toContainText('기본')
  } finally {
    await new Promise<void>(resolve => gateway.close(() => resolve()))
  }
})
