import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { createBot, initVault, type VaultPaths } from 'core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
let app: ElectronApplication
let paths: VaultPaths
test.beforeAll(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  const root = await mkdtemp(join(REPO_TMP, 'e2e-failed-draft-'))
  paths = await initVault(root, { git: false })
  app = await electron.launch({
    args: [MAIN_ENTRY, '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: await mkdtemp(join(REPO_TMP, 'e2e-failed-draft-userdata-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1' },
  })
})
test.afterAll(async () => { await app?.close() })

test('a message typed after a failed send replaces the put-back draft instead of joining it', async () => {
  const list = await listWindow(app)
  await expect.poll(() => list.evaluate(() => window.engram.botsList()).then(() => true, () => false)).toBe(true)
  const bot = await createBot(paths, { name: 'Failed draft check' })
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', (event, request: { channel: string }) => { event.sender.send('engram:event', { type: 'chat:error', channel: request.channel, message: 'Connection failed' }); return { ok: true } })
  })
  const page = await roomWindow(app, bot.id)
  await windowPng(app, page)
  const input = page.getByTestId('bots-input')
  await input.fill('이대로 진행')
  await input.press('Enter')
  await expect(input).toHaveValue('이대로 진행')
  const failed = page.getByTestId('bubble-failed')
  await expect(failed.locator('p')).toHaveText(['문제가 생겨서 이번 건 끝내지 못했어요. 한 번 더 말씀해 주시면 다시 해볼게요.'])
  await expect(failed).not.toContainText('Connection failed')
  await expect(failed.locator('details, summary, pre')).toHaveCount(0)
  await expect(failed.getByTestId('bubble-resend')).toHaveCount(1)
  await expect(input).toBeFocused()
  await page.keyboard.type('이어서 해줘')
  await expect(input).toHaveValue('이어서 해줘')
  await page.keyboard.press('Enter')
  await expect(page.locator('.bubble-msg.user').last()).toHaveText('이어서 해줘')
  await expect(input).toHaveValue('이어서 해줘')
  await input.click()
  await page.keyboard.type('!')
  await expect(input).toHaveValue('이어서 해줘!')
  await page.keyboard.press('Enter')
  await expect(failed).toHaveCount(3)
  await expect(input).toHaveValue('이어서 해줘!')
  await input.press('Enter')
  await expect(failed).toHaveCount(4)
  await expect(input).toHaveValue('')
})
