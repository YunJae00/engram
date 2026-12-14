import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { createBot, initVault, readBotTranscript, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { roomWindow } from './room-window.mjs'

const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

test('a failed answer is one plain fixed line, still there once after a reload, in the thread language, with no error card, raw error, details, send again or continue chip', async () => {
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, 'e2e-error-reload-'))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  const botId = (await createBot(paths, { name: 'Error fixture' })).id
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'e2e-error-reload-data-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: await mkdtemp(join(tmp, 'e2e-error-reload-mock-')), ENGRAM_HIDDEN: '1' } })
  const page = await roomWindow(app, botId)
  const input = page.getByTestId('bots-input')
  await input.fill('회의록을 정리해 주세요'); await input.press('Enter')
  const said = page.locator('.bots-view .bubble-msg.assistant')
  const card = page.locator('.bots-view [data-testid="bubble-failed"]')
  const line = '이번 일은 여기까지 할 수 있어요. 못 끝낸 부분은 이어서 해볼게요.'
  await expect(said, 'ERROR-RELOAD shown live').toHaveText([line], { timeout: 30_000 })
  await expect(card, 'ERROR-RELOAD no error card live').toHaveCount(0)
  await expect.poll(async () => (await readBotTranscript(paths, botId)).map(turn => [turn.role, turn.text, !!turn.error]), { message: 'ERROR-RELOAD saved once' }).toEqual([['user', '회의록을 정리해 주세요', false], ['assistant', line, false]])
  await page.reload()
  await expect(page.getByTestId('room-view')).toBeAttached()
  await expect(page.locator('.bots-view .bubble-msg.user')).toHaveText(['회의록을 정리해 주세요'])
  await expect(said, 'ERROR-RELOAD still there once, localized').toHaveText([line])
  await expect(card, 'ERROR-RELOAD no error card').toHaveCount(0)
  await expect(page.locator('.bots-view'), 'ERROR-RELOAD no raw error').not.toContainText(/mock|canned|job kind/)
  await expect(page.locator('.bots-view .bots-thread').locator('details, summary, pre'), 'ERROR-RELOAD no details or copy').toHaveCount(0)
  await expect(page.locator('.bots-view').getByRole('button', { name: '다시 보내기' }), 'ERROR-RELOAD no send again').toHaveCount(0)
  await expect(page.getByTestId('answer-outage-retry')).toHaveCount(0)
  await expect(page.locator('.bots-view'), 'ERROR-RELOAD no continue note or chip').not.toContainText('이어서 해줘')
})
