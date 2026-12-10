import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBot, initVault, PERSON_MEMORY, recordFacts, resetBotsToV2 } from 'core'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
let app: ElectronApplication
let page: Page
const dirs: string[] = []
const mine = () => page.getByTestId('list-section-mine')
const head = () => page.getByTestId('main-room').getByTestId('room-head')

test.describe.serial('naming bots and my profile', () => {
  test.beforeAll(async () => {
    await mkdir(TMP, { recursive: true })
    const vault = await mkdtemp(join(TMP, 'e2e-bot-naming-')), profile = await mkdtemp(join(TMP, 'e2e-bot-naming-profile-'))
    dirs.push(vault, profile)
    const paths = await initVault(vault, { git: false })
    await resetBotsToV2(paths)
    await createBot(paths, { name: 'Marigold' })
    await recordFacts(paths, PERSON_MEMORY, [{ text: 'Cycles to work on weekdays.', kind: 'profile' }])
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en', onboarded: true, personName: 'Harin' }))
    app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
      ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
    } })
    page = await listWindow(app)
    await expect(page.getByTestId('list-window')).toBeVisible()
  })

  test.afterAll(async () => {
    await closeTestApp(app)
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  test('a new bot opens its room with the name field ready, and the name it gets shows in the list, the room head and the @ list', async () => {
    const before = await mine().locator('.list-row').count()
    await page.getByTestId('list-plus').click()
    await page.getByTestId('list-new-bot').click()
    const field = head().getByTestId('bot-name-field')
    await expect(field).toBeFocused()
    await expect(mine().locator('.list-row')).toHaveCount(before + 1)
    await field.pressSequentially('Marigold')
    await field.press('Enter')
    await expect(head().getByTestId('bot-name-note')).toBeVisible()
    await expect(field).toBeFocused()
    await field.fill('  Juniper  ')
    await field.press('Enter')
    await expect(head().locator('.room-chip')).toHaveText('Juniper')
    await expect(page.getByTestId('main-room').getByTestId('bots-input')).toBeFocused()
    await expect(mine()).toContainText('Juniper')
    await mine().locator('.list-row', { hasText: 'Marigold' }).locator('.list-row-main').click()
    const input = page.getByTestId('main-room').getByTestId('bots-input')
    await input.fill('@Jun')
    await expect(page.locator('.mention-list')).toContainText('Juniper')
    await input.fill('')
  })

  test('a bot is renamed from its profile, the new name shows at once in the list and the room head, and a name in use is refused as taken, also in other letter case', async () => {
    await mine().locator('.list-row', { hasText: 'Juniper' }).locator('.list-row-face').click()
    const sheet = page.getByTestId('profile-sheet')
    await sheet.getByTestId('bot-rename').click()
    const field = sheet.getByTestId('bot-name-field')
    await expect(field).toHaveValue('Juniper')
    await field.fill('mariGOLD')
    await field.press('Enter')
    await expect(sheet.getByTestId('bot-name-note')).toHaveText('Another bot already has this name.')
    await field.fill('Willow')
    await field.press('Enter')
    await expect(sheet.getByTestId('bot-name')).toContainText('Willow')
    await expect(mine()).toContainText('Willow')
    await expect(mine()).not.toContainText('Juniper')
    await sheet.getByTestId('profile-chat').click()
    await expect(head().locator('.room-chip')).toHaveText('Willow')
  })

  test('the face at the foot of the list opens my own profile with my counts and what my bots know about me, and nothing above the search', async () => {
    await expect(page.getByTestId('list-profile')).toHaveCount(0)
    await page.getByTestId('list-me').click()
    const sheet = page.getByTestId('my-sheet')
    await expect(sheet).toContainText('Harin')
    await expect(sheet.getByTestId('my-counts')).toHaveText('My bots 3 · Friends 0')
    await expect(sheet.getByTestId('my-known')).toContainText('Cycles to work on weekdays')
    await expect(sheet.locator('input, textarea, select')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
  })
})
