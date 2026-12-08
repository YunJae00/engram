import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
let app: ElectronApplication | undefined
let list: Page
const dirs: string[] = []
const row = (id: string) => list.getByTestId(`list-row-${id}`)
const rowFace = (id: string) => row(id).locator('.face-bot > .bot-avatar')

async function square(locator: Locator, side: number): Promise<void> {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  expect(Math.abs(box!.width - side)).toBeLessThanOrEqual(1)
  expect(Math.abs(box!.height - side)).toBeLessThanOrEqual(1)
}

async function room(id: string): Promise<Page> {
  const page = await roomWindow(app!, id)
  await windowSize(app!, page, 1280, 800)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return page
}

const emit = (id: string, working: boolean) => sendEngramEvent(app!, { type: 'bot:working', channel: `bot-${id}`, working })

test.describe.serial('bot avatar ui', () => {
  test.beforeAll(async () => {
    await mkdir(TMP, { recursive: true })
    const vault = await mkdtemp(join(TMP, 'e2e-bot-avatar-ui-')), profile = await mkdtemp(join(TMP, 'e2e-bot-avatar-ui-profile-'))
    dirs.push(vault, profile)
    await seedVisualVault(vault)
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
    app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
      ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
    } })
    list = await listWindow(app)
    await list.emulateMedia({ reducedMotion: 'reduce' })
    await expect(list.getByTestId('list-window')).toBeVisible()
  })

  test.afterAll(async () => {
    await closeTestApp(app)
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  test('an empty room shows its bot at 80px as a rippling orb', async () => {
    const page = await room('vis-new')
    const avatar = page.locator('[data-testid="bot-empty"] > .bot-avatar[data-size="64"][data-state="idle"]')
    await expect(avatar).toBeVisible()
    await square(avatar, 80)
    await expect(avatar.locator('.bot-orb')).toHaveCount(1)
    await expect(avatar.locator('.bot-orb')).toHaveAttribute('data-master', 'full')
    await expect(avatar.locator('.bot-orb')).toHaveAttribute('data-ripple', 'true')
    await expect(avatar.locator('canvas')).toHaveCount(0)
    await expect(avatar.locator('img')).toHaveCount(0)
    await expect(page.locator('[data-testid="bot-empty"] [data-icon="bot-face"]')).toHaveCount(0)
  })

  test('list rows show 40px still orb faces with no activity icon', async () => {
    const avatar = rowFace('vis-chat')
    await expect(avatar).toBeVisible()
    await square(avatar, 40)
    await expect(avatar).toHaveAttribute('data-state', 'idle')
    await expect(avatar.locator('.bot-orb')).toHaveCount(1)
    await expect(avatar.locator('.bot-orb')).toHaveAttribute('data-master', 'full')
    await expect(avatar.locator('.bot-orb')).not.toHaveAttribute('data-ripple')
    await expect(avatar.locator('.bot-orb-work')).toHaveCSS('opacity', '0')
    await expect(row('vis-chat').locator('.bot-avatar-primary, .bot-activity-icon')).toHaveCount(0)
    await expect(list.locator('[data-testid="list-section-mine"] .face-bot > .bot-avatar:not(:has(.bot-orb))')).toHaveCount(0)
    await expect(list.locator('[data-testid="list-section-mine"] [data-icon="bot-face"]')).toHaveCount(0)
  })

  test('a working bot says so in its room while the faces stay still', async () => {
    const page = await room('vis-budget')
    const head = page.getByTestId('room-head').locator('.bot-avatar')
    await expect(head).toBeVisible()
    await square(head, 32)
    await emit('vis-budget', true)
    await expect(page.getByTestId('room-status')).toHaveText('Working')
    await expect(head).toHaveAttribute('data-state', 'idle')
    await expect(head.locator('.bot-orb')).toHaveAttribute('data-motion', 'static')
    await expect(rowFace('vis-budget')).toHaveAttribute('data-state', 'idle')
    await emit('vis-budget', false)
    await expect(page.getByTestId('room-status')).toHaveCount(0)
  })

  test('the lead comes first in My bots and a failed run leaves its room quiet', async () => {
    await expect(list.locator('[data-testid="list-section-mine"] .list-row').first()).toHaveAttribute('data-testid', 'list-row-vis-primary')
    await expect(rowFace('vis-primary').locator('.bot-orb')).toHaveCount(1)
    const page = await room('vis-primary')
    await emit('vis-primary', true)
    await expect(page.getByTestId('room-status')).toBeVisible()
    await sendEngramEvent(app!, { type: 'chat:error', channel: 'bot-vis-primary', message: 'Could not finish' })
    await emit('vis-primary', false)
    await expect(page.getByTestId('room-status')).toHaveCount(0)
    await expect(page.getByTestId('room-head').locator('.bot-avatar')).toHaveAttribute('data-state', 'idle')
  })

  test('avatars come back after a reload', async () => {
    await list.reload()
    await expect(list.getByTestId('list-window')).toBeVisible()
    await expect(rowFace('vis-chat').locator('.bot-orb')).toBeVisible()
    const page = await room('vis-new')
    await page.reload()
    await expect(page.locator('[data-testid="bot-empty"] .bot-orb')).toBeVisible()
  })
})
