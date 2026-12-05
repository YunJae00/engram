import { expect, test, _electron as electron } from '@playwright/test'
import { createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'

test('an offer left in the notebook by an older version puts no card in the room, and the person writes on as usual', async () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, 'e2e-study-card-'))
  const userData = await mkdtemp(join(tmp, 'e2e-study-card-data-'))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  const botId = (await createBot(paths, { name: 'Leftover fixture' })).id
  await mkdir(paths.cache, { recursive: true })
  await writeFile(join(paths.cache, 'studies.json'), JSON.stringify([{ id: 'study-9', botId, what: 'Where the travel forms live', where: [], ask: 'Find the travel form', state: 'offered', at: new Date().toISOString() }]))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('shell')).toBeVisible()
    await page.getByTestId(`bot-${botId}`).click()
    await expect(page.getByTestId('bots-thread')).toBeVisible()
    await expect(page.getByTestId('study-offer')).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const input = page.getByTestId('bots-input')
    await input.fill('Show me the expense policy instead')
    await input.press('Enter')
    await expect(page.getByTestId('bots-thread')).toContainText('Show me the expense policy instead')
    await expect(page.getByTestId('study-offer')).toHaveCount(0)
  } finally { await closeTestApp(app) }
})
