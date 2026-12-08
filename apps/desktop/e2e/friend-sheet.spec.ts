import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createBot, FRIEND_LINK, initVault, readBotTranscript, readFriends, resetBotsToV2, type VaultPaths } from 'core'
import jsQR from 'jsqr'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const LINK = new RegExp(`^${FRIEND_LINK.replace(/[./]/g, '\\$&')}[\\w-]+\\.[\\w-]+$`)
const apps: ElectronApplication[] = []

test.afterAll(async () => { for (const app of apps.splice(0)) await closeTestApp(app) })

async function launch(name: string, person: string, bots: { name: string; purpose?: string }[]): Promise<{ app: ElectronApplication; list: Page; paths: VaultPaths }> {
  await mkdir(TMP, { recursive: true })
  const root = await mkdtemp(join(TMP, `e2e-sheet-${name}-`)), mock = await mkdtemp(join(TMP, `e2e-sheet-mock-${name}-`)), userData = await mkdtemp(join(TMP, `e2e-sheet-userdata-${name}-`))
  await writeFile(join(mock, 'default.md'), 'Fine, thanks.')
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en', personName: person }))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  for (const bot of bots) await createBot(paths, bot)
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1', ENGRAM_FRIEND_LOOPBACK: '1' },
  })
  apps.push(app)
  const list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  return { app, list, paths }
}

async function openSheet(list: Page): Promise<Locator> {
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-add-friend').click()
  const sheet = list.getByTestId('add-friend-sheet')
  await expect(sheet).toBeVisible()
  return sheet
}

async function scan(app: ElectronApplication, sheet: Locator): Promise<string> {
  const image = sheet.locator('.friend-code img')
  await expect(image).toBeVisible()
  const src = (await image.getAttribute('src'))!
  const { width, height, data } = await app.evaluate(({ nativeImage }, url) => {
    const one = nativeImage.createFromDataURL(url), size = one.getSize()
    return { width: size.width, height: size.height, data: [...one.toBitmap()] }
  }, src)
  const text = jsQR(new Uint8ClampedArray(data), width, height)?.data ?? ''
  expect(text).toMatch(LINK)
  await expect(sheet).not.toContainText(text)
  return text
}

test('two people become friends through the add-friend sheet, and one sees the other\'s bots as a section whose bots each answer in their own room', async () => {
  const near = await launch('near', 'Sodam', [])
  const far = await launch('far', 'Haram', [{ name: 'Chisel', purpose: 'finishing' }])

  const give = await openSheet(near.list)
  await expect(give.getByTestId('friend-give')).toHaveAttribute('aria-selected', 'true')
  const invite = await scan(near.app, give)
  await give.getByTestId('friend-copy').click()
  await expect(give.getByTestId('friend-copy')).toHaveText('Copied')

  const take = await openSheet(far.list)
  await take.getByTestId('friend-take').click()
  await take.getByTestId('friend-paste').fill(invite)
  await take.getByTestId('friend-open').click()
  const reply = await scan(far.app, take)
  expect(reply).not.toBe(invite)

  await give.getByTestId('friend-paste').fill(reply)
  await give.getByTestId('friend-open').click()
  await expect(give.getByTestId('friend-outcome')).toHaveAttribute('data-ok', 'true')
  await expect(give.getByTestId('friend-outcome')).toContainText('Haram')
  await expect(take.getByTestId('friend-outcome')).toHaveAttribute('data-ok', 'true')
  await expect(take.getByTestId('friend-outcome')).toContainText('Sodam')
  await expect(take.locator('.friend-code')).toHaveCount(0)
  await expect(give.locator('.friend-code')).toHaveCount(0)
  await far.list.keyboard.press('Escape')
  await near.list.keyboard.press('Escape')

  await expect.poll(async () => (await readFriends(far.paths)).friends.map(one => [one.owner, one.status]), { timeout: 30_000 }).toEqual([['Sodam', 'active']])
  const section = near.list.getByTestId('list-section-friend')
  await expect(section.getByRole('heading')).toContainText('Haram')
  await expect(section.locator('.list-row-name')).toHaveText(['Openus', 'Chisel'], { timeout: 30_000 })

  const row = section.locator('.list-row', { hasText: 'Chisel' })
  const id = (await row.getAttribute('data-testid'))!.replace('list-row-', '')
  expect(id).toMatch(/^friend-[0-9a-f]{16}-bot-/)
  const opened = near.app.waitForEvent('window', { predicate: win => win.url().endsWith(`#room/${encodeURIComponent(id)}`) })
  await row.locator('button').click()
  const room = await opened
  await expect(room.getByTestId('room-head')).toContainText('Chisel')
  await expect(room.getByTestId('room-head')).toContainText('Haram')
  await room.getByTestId('bots-input').fill('How is the finishing going?')
  await room.getByTestId('bots-input').press('Enter')
  await expect.poll(async () => (await readBotTranscript(near.paths, id, 50)).filter(turn => turn.role === 'assistant' && turn.text).map(turn => turn.by?.name), { timeout: 60_000 }).toEqual(['Chisel'])
  await expect(room.getByTestId('room-thread').locator('.bubble-msg.assistant')).toHaveCount(1)
})
