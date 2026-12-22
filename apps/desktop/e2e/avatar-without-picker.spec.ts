import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, characterArt, windowSize } from './navigation.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'
import { seedVisualVault, CHAT_ID } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const apps: ElectronApplication[] = []
const dirs: string[] = []
const PICKER = ['avatar-picker', 'avatar-picker-file', 'avatar-picker-default', 'create-bot-dialog', 'create-bot-avatar-change', 'bots-title-pill', 'bot-info-pane', 'bot-info-avatar']

async function launch(): Promise<{ app: ElectronApplication; list: Page }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-avatar-picker-')), profile = await mkdtemp(join(TMP, 'e2e-avatar-picker-profile-'))
  dirs.push(vault, profile)
  await seedVisualVault(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  apps.push(app)
  const list = await listWindow(app)
  await list.emulateMedia({ reducedMotion: 'reduce' })
  await expect(list.getByTestId('list-window')).toBeVisible()
  return { app, list }
}

async function room(app: ElectronApplication, id: string): Promise<Page> {
  const page = await roomWindow(app, id)
  await windowSize(app, page, 1280, 800)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return page
}

async function noPicker(scope: Page | Locator): Promise<void> {
  for (const id of PICKER) await expect(scope.getByTestId(id)).toHaveCount(0)
  await expect(scope.locator('.avatar-picker-cell, [role="radiogroup"]')).toHaveCount(0)
}

const avatarOf = (page: Page, id: string) => page.evaluate(async id => (await window.engram.botsList()).find(bot => bot.id === id)?.avatar ?? null, id)

test.afterEach(async () => {
  while (apps.length) await closeTestApp(apps.pop())
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test.describe('avatars without a picker', () => {
  test('the list, its + menu and a new bot room offer no avatar picker or photo upload', async () => {
    const { app, list } = await launch()
    await noPicker(list)
    await expect(list.getByTestId('list-window').locator('input[type="file"]')).toHaveCount(0)
    await list.getByTestId('list-plus').click()
    const menu = list.getByTestId('list-plus-menu')
    await expect(menu.getByRole('menuitem')).toHaveText(['New bot', 'New group', 'Add friend'])
    await noPicker(list)
    await expect(list.getByTestId('list-new-bot')).toBeFocused()
    await list.keyboard.press('ArrowDown')
    await expect(list.getByTestId('list-new-group')).toBeFocused()
    const rowsBefore = await list.locator('.list-row-main').count()
    await list.evaluate(async () => { await window.engram.botCreate({ name: '새로 온 봇' }) })
    await expect(list.locator('.list-row-main')).toHaveCount(rowsBefore + 1)
    await expect(list.getByTestId('list-new-group')).toBeFocused()
    await list.keyboard.press('ArrowUp')
    await expect(list.getByTestId('list-new-bot')).toBeFocused()
    await list.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    const known = new Set(await list.evaluate(async () => (await window.engram.botsList()).map(bot => bot.id)))
    await list.getByTestId('list-plus').click()
    await list.getByTestId('list-new-bot').click()
    await expect.poll(() => list.evaluate(async () => (await window.engram.botsList()).length)).toBe(known.size + 1)
    const made = await shownRoom(list, await list.evaluate(async known => (await window.engram.botsList()).find(bot => !known.includes(bot.id))!.id, [...known]))
    await expect(made.getByTestId('room-view')).toBeAttached()
    expect(app.windows()).toHaveLength(1)
    await noPicker(made)
    await expect(made.getByTestId('bot-empty').getByRole('tab')).toHaveCount(0)
    await expect(made.getByText('PNG', { exact: false })).toHaveCount(0)
    const id = await list.evaluate(async known => (await window.engram.botsList()).find(bot => !known.includes(bot.id))!.id, [...known])
    expect(await characterArt(made.locator('[data-testid="bot-empty"] > .avatar'))).toBe(await characterArt(list.locator(`[data-testid="list-row-${id}"] .avatar`)))
    await list.getByTestId('list-plus').click()
    await list.getByTestId('list-add-friend').click()
    await expect(list.getByTestId('add-friend-sheet')).toBeVisible()
    await noPicker(list)
    await list.keyboard.press('Escape')
    await expect(list.getByTestId('add-friend-sheet')).toHaveCount(0)
  })

  test('a saved character shows on the list row, the room head and the empty room', async () => {
    const { app, list } = await launch()
    const page = await room(app, 'vis-new')
    await expect(page.getByTestId('bot-empty')).toBeVisible()
    await noPicker(page)
    await page.evaluate(id => window.engram.botUpdate(id, { avatar: { character: 'orb-lilac' } }), 'vis-new')
    await expect.poll(() => avatarOf(page, 'vis-new')).toEqual({ character: 'orb-lilac' })
    const face = await characterArt(list.locator('[data-testid="list-row-vis-new"] .avatar'))
    expect(await characterArt(page.locator('[data-testid="bot-empty"] > .avatar'))).toBe(face)
    expect(await characterArt(page.getByTestId('room-head').locator('.avatar'))).toBe(face)
    const chat = await characterArt(list.locator(`[data-testid="list-row-${CHAT_ID}"] .avatar`))
    expect(chat, 'each bot has its own face').not.toBe(face)
    await list.evaluate(id => window.engram.botUpdate(id, { avatar: { character: 'orb-teal' } }), CHAT_ID)
    await expect.poll(() => avatarOf(list, CHAT_ID)).toEqual({ character: 'orb-teal' })
    expect(await characterArt(list.locator(`[data-testid="list-row-${CHAT_ID}"] .avatar`))).toBe(chat)
  })

  test('a chat room has no picker, info pane or title pill', async () => {
    const { app } = await launch()
    const page = await room(app, CHAT_ID)
    await expect(page.getByTestId('bots-thread')).toBeVisible()
    await noPicker(page)
  })

  test('one large avatar in an empty room', async () => {
    const { app } = await launch()
    const page = await room(app, 'vis-new')
    await expect(page.getByTestId('bot-empty')).toBeVisible()
    const large = await page.getByTestId('room-view').evaluate(node => [...node.querySelectorAll('.avatar')]
      .filter(el => { const r = el.getBoundingClientRect(); return r.width >= 64 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) })
      .map(el => el.getAttribute('data-character')))
    expect(large.length, 'ONE-PREVIEW empty-room').toBe(1)
  })
})
