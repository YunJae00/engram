import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { characterIndex, defaultCharacter, resolveCharacter } from '../../../packages/core/src/bot-character.js'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const apps: ElectronApplication[] = []
const dirs: string[] = []
const FORM = '[data-testid^="create-bot-"], [data-testid="avatar-picker"], input[type="file"], [role="dialog"]'

async function launch(theme: 'light' | 'dark', engine = 'none'): Promise<{ app: ElectronApplication; list: Page }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-new-bot-')), profile = await mkdtemp(join(TMP, 'e2e-new-bot-profile-'))
  dirs.push(vault, profile)
  await seedVisualVault(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme, uiLanguage: 'en' }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: engine, ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  apps.push(app)
  const list = await listWindow(app)
  await list.emulateMedia({ reducedMotion: 'reduce' })
  await expect(list.getByTestId('list-window')).toBeVisible()
  return { app, list }
}

const bots = (page: Page) => page.evaluate(() => window.engram.botsList())

async function newBot(app: ElectronApplication, list: Page): Promise<Page> {
  await list.getByTestId('list-plus').click()
  const [room] = await Promise.all([
    app.waitForEvent('window', { predicate: win => win.url().includes('#room/') }),
    list.getByTestId('list-new-bot').click(),
  ])
  await expect(room.getByTestId('room-view')).toBeAttached()
  return room
}

test.afterEach(async () => {
  while (apps.length) await closeTestApp(apps.pop())
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test.describe('new bot without a dialog', () => {
  test('New bot opens its room at once with no dialog or form, in light and dark', async () => {
    for (const theme of ['light', 'dark'] as const) {
      const { app, list } = await launch(theme)
      const room = await newBot(app, list)
      for (const page of [list, room]) await expect(page.locator(FORM)).toHaveCount(0)
      await expect(list.getByTestId('list-plus-menu')).toHaveCount(0)
      await expect(room.locator('[data-testid="bot-empty"] h2')).toHaveText('New bot')
      await expect(room.getByTestId('room-head')).toContainText('New bot')
      await closeTestApp(apps.pop())
    }
  })

  test('a new bot gets the face of its real id and opens an empty chat', async () => {
    const { app, list } = await launch('light', 'mock')
    const before = await bots(list)
    const ids = new Set(before.map(one => one.id))
    const room = await newBot(app, list)
    await expect.poll(async () => (await bots(list)).filter(one => !ids.has(one.id)).length).toBe(1)
    const created = (await bots(list)).find(one => !ids.has(one.id))!
    const prev = before.at(-1)!
    expect(room.url()).toContain(`#room/${encodeURIComponent(created.id)}`)
    expect(created.name).toBe('New bot')
    expect(created.avatar).toEqual({ character: defaultCharacter(created.id, characterIndex(resolveCharacter(prev.id, prev.avatar))) })
    expect(created.templateId).toBeFalsy()
    expect(created.label).toBeFalsy()
    const character = (created.avatar as { character: string }).character
    await expect(room.locator('[data-testid="bot-empty"] h2')).toHaveText('New bot')
    await expect(room.locator('[data-testid="bot-empty"] .bot-avatar')).toHaveAttribute('data-character', character)
    await expect(list.locator(`[data-testid="list-row-${created.id}"] .bot-avatar`)).toHaveAttribute('data-character', character)
    await room.waitForTimeout(1000)
    await expect(room.locator('.bubble-turn.mine')).toHaveCount(0)
  })

  test('there is no avatar picker or photo upload; a stored face still shows in the room', async () => {
    const { app, list } = await launch('light')
    const room = await newBot(app, list)
    for (const page of [list, room]) {
      await expect(page.getByTestId('avatar-picker')).toHaveCount(0)
      await expect(page.locator('input[type="file"]')).toHaveCount(0)
    }
    const id = decodeURIComponent(room.url().split('#room/')[1]!)
    await list.evaluate(one => window.engram.botUpdate(one, { avatar: { character: 'orb-blue' } }), id)
    await expect.poll(async () => (await bots(list)).find(one => one.id === id)?.avatar).toEqual({ character: 'orb-blue' })
    await expect(room.locator('[data-testid="bot-empty"] .bot-avatar')).toHaveAttribute('data-character', 'orb-blue')
  })

  test('first paint of the new room shows the face, the name and the input only', async () => {
    const { app, list } = await launch('light')
    const room = await newBot(app, list)
    await expect(room.locator('[data-testid="bot-empty"] .bot-avatar')).toBeVisible()
    await expect(room.locator('[data-testid="bot-empty"] h2')).toBeVisible()
    await expect(room.getByTestId('bots-input')).toBeVisible()
    await expect(room.locator('[data-testid^="create-bot-"]')).toHaveCount(0)
    await expect(room.locator('select, details')).toHaveCount(0)
    await expect(room.locator('input[type="file"]')).toHaveCount(0)
    await expect(room.locator('.bubble-turn')).toHaveCount(0)
  })

  test('Escape closes only the plus menu and creates nothing', async () => {
    const { app, list } = await launch('light')
    const count = (await bots(list)).length
    await list.getByTestId('list-plus').click()
    await expect(list.getByTestId('list-plus-menu')).toBeVisible()
    await list.keyboard.press('Escape')
    await expect(list.getByTestId('list-plus-menu')).toHaveCount(0)
    expect((await bots(list)).length).toBe(count)
    expect(app.windows()).toHaveLength(1)
    await expect(list.getByTestId('list-window')).toBeVisible()
  })
})
