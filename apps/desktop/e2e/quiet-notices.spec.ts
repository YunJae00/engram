import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { createBot, initVault, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listWindow, roomWindow } from './room-window.mjs'

const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
let app: ElectronApplication
let paths: VaultPaths

test.beforeAll(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  const root = await mkdtemp(join(REPO_TMP, 'e2e-quiet-notices-'))
  paths = await initVault(root, { git: false })
  const userData = await mkdtemp(join(REPO_TMP, 'e2e-quiet-notices-userdata-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'ko' }))
  app = await electron.launch({
    args: [MAIN_ENTRY, '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1' },
  })
})
test.afterAll(async () => { await app?.close() })

test('a failed turn says why in one sentence and can be sent again from its own line, also after a later answer', async () => {
  const list = await listWindow(app)
  await expect.poll(() => list.evaluate(() => window.engram.botsList()).then(() => true, () => false)).toBe(true)
  const bot = await createBot(paths, { name: '온실 담당' })
  await app.evaluate(({ ipcMain }) => {
    let sent = 0
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', (event, request: { channel: string }) => {
      event.sender.send('engram:event', ++sent === 1
        ? { type: 'chat:error', channel: request.channel, message: '[claude] {"type":"error","error":{"message":"429 rate_limit"}}', kind: 'rate' }
        : { type: 'chat:done', channel: request.channel, text: sent === 2 ? '토요일 오전이 좋아요.' : '물은 아침에 한 번이면 돼요.' })
      return { ok: true }
    })
  })
  const page = await roomWindow(app, bot.id)
  const input = page.getByTestId('bots-input')
  await input.fill('온실 토마토 물은 얼마나 줘요')
  await input.press('Enter')
  const failed = page.getByTestId('bubble-failed')
  await expect(failed.locator('p')).toHaveText(['AI 사용 한도에 걸렸어요.'])
  await expect(failed).not.toContainText('rate_limit')
  await expect(failed.getByTestId('bubble-resend')).toHaveText('다시 보내기')
  await input.fill('모종 심는 날은 언제가 좋아요')
  await input.press('Enter')
  await expect(page.locator('.bubble-msg.assistant').last()).toContainText('토요일 오전이 좋아요.')
  await expect(failed.getByTestId('bubble-resend')).toHaveCount(1)
  await failed.getByTestId('bubble-resend').click()
  await expect(page.locator('.bubble-msg.user')).toHaveText(['온실 토마토 물은 얼마나 줘요', '모종 심는 날은 언제가 좋아요', '온실 토마토 물은 얼마나 줘요'])
  await expect(page.locator('.bubble-msg.assistant').last()).toContainText('물은 아침에 한 번이면 돼요.')
  await expect(failed).toHaveCount(1)
  await expect(page.getByTestId('bubble-resend')).toHaveCount(0)
  await expect(page.locator('.toast, [data-testid=unhealthy-banner], [data-testid=update-banner]')).toHaveCount(0)
})

test('opening says so in plain words, and a failure to open is one sentence with no folder path or raw error', async () => {
  const list = await listWindow(app)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('vault:isReady')
    ipcMain.handle('vault:isReady', () => false)
  })
  await list.reload()
  const opening = list.getByTestId('vault-opening')
  await expect(opening).toHaveText('여는 중…')
  await expect(list.locator('body')).not.toContainText('볼트')
  await app.evaluate(({ BrowserWindow }, root) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'vault:error', root })
  }, paths.root)
  const broken = list.getByTestId('vault-failed')
  await expect(broken.locator('strong')).toHaveText('Openus를 열지 못했어요. 다시 시도해 주세요.')
  await expect(broken.locator('code, p')).toHaveCount(0)
  await expect(broken).not.toContainText(paths.root)
  await expect(broken).not.toContainText('볼트')
  await expect(broken.getByRole('button')).toHaveText(['폴더 보기', '다시 시도'])
})
