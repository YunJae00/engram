import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { initVault } from 'core'
import { assignCharacter, ORBS, resolveCharacter } from '../../../packages/core/src/bot-character.js'
import { closeTestApp, characterArt, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { seedVisualVault, CHAT_ID } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const PHOTO_ID = 'vis-photo'
const apps: ElectronApplication[] = []
const dirs: string[] = []

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-avatar-system-')), profile = await mkdtemp(join(TMP, 'e2e-avatar-system-profile-'))
  dirs.push(vault, profile)
  await seedVisualVault(vault)
  const { cache } = await initVault(vault, { git: false })
  const file = join(cache, 'bots.json')
  const stored = JSON.parse(await readFile(file, 'utf8')) as { bots: Record<string, unknown>[] }
  stored.bots.push({ id: PHOTO_ID, name: 'Old portrait', purpose: '', createdAt: '2026-01-05T09:00:00.000Z', avatar: { image: `bot-avatars/${PHOTO_ID}.png` } })
  await writeFile(file, JSON.stringify(stored))
  await mkdir(join(cache, 'bot-avatars'), { recursive: true })
  await writeFile(join(cache, 'bot-avatars', `${PHOTO_ID}.png`), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  apps.push(app)
  const page = await listWindow(app)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('list-window')).toBeVisible()
  return { app, page }
}

async function room(app: ElectronApplication, id: string): Promise<Page> {
  const page = await roomWindow(app, id)
  await windowSize(app, page, 1280, 800)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return page
}

const rowAvatar = (page: Page, id: string) => page.locator(`[data-testid="list-row-${id}"] .avatar`)
const list = (page: Page) => page.evaluate(() => window.engram.botsList())

async function sharp(avatar: Locator, px: number): Promise<string> {
  await avatar.scrollIntoViewIfNeeded()
  const src = await characterArt(avatar)
  const m = await avatar.evaluate(node => {
    const img = node.querySelector('[data-art]')!
    const a = node.getBoundingClientRect(), b = img.getBoundingClientRect()
    let clipped = false
    for (let el = node.parentElement; el && el !== document.body; el = el.parentElement) {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el)
      if (s.overflow !== 'visible' && (b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.top < r.top - 0.5 || b.bottom > r.bottom + 0.5)) clipped = true
    }
    return { box: [a.width, a.height], face: [b.width, b.height], canvases: node.querySelectorAll('canvas').length, clipped, moving: node.getAnimations({ subtree: true }).length }
  })
  expect(m.box).toEqual([px, px])
  expect(m.face).toEqual([px, px])
  expect(m.canvases).toBe(0)
  expect(m.clipped).toBe(false)
  expect(m.moving).toBe(0)
  expect(src).not.toMatch(/bot-avatars|^blob:/)
  return src
}

test.afterEach(async () => {
  while (apps.length) await closeTestApp(apps.pop())
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test('8-character assignment, each bot its own face on the list and in the room, and no picker or photo', async () => {
  const { app, page } = await launch()
  const faces = new Map<string, string>()
  const own = async (id: string, avatar: Locator, px: number) => {
    const art = await sharp(avatar, px)
    expect(art, id).toBe(faces.get(id) ?? art)
    faces.set(id, art)
  }

  for (const id of [CHAT_ID, 'vis-budget', PHOTO_ID]) await own(id, rowAvatar(page, id), 40)
  expect(new Set(faces.values()).size).toBe(3)

  const before = (await list(page)).length
  for (let i = 0; i < 5; i++) await page.evaluate(n => window.engram.botCreate({ name: `Chat ${n}` }), i)
  const bots = await list(page)
  expect(bots.length).toBe(before + 5)
  const made = bots.slice(-5)
  for (let i = 0; i < made.length; i++) {
    const earlier = bots.slice(0, bots.length - 5 + i)
    const expected = assignCharacter(made[i]!.id, earlier)
    expect(made[i]!.avatar).toEqual({ character: expected })
    const worn = earlier.map(one => resolveCharacter(one.id, one.avatar)), times = (orb: string) => worn.filter(one => one === orb).length
    expect(times(expected)).toBe(Math.min(...ORBS.map(times)))
    await own(made[i]!.id, rowAvatar(page, made[i]!.id), 40)
  }

  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible()
  for (const bot of made) await own(bot.id, rowAvatar(page, bot.id), 40)
  expect((await list(page)).slice(-5).map(b => b.avatar)).toEqual(made.map(b => b.avatar))

  const target = made[2]!
  const chat = await room(app, target.id)
  const empty = chat.locator('[data-testid="bot-empty"] > .avatar')
  await own(target.id, empty, 72)
  await own(target.id, chat.getByTestId('room-head').locator('.avatar'), 20)
  for (const id of ['bots-title-pill', 'bot-info-pane', 'bot-info-avatar', 'avatar-picker', 'create-bot-dialog']) await expect(chat.getByTestId(id)).toHaveCount(0)
  await expect(chat.getByTestId('room-view').getByRole('tab')).toHaveCount(0)
  await expect(chat.getByRole('radio')).toHaveCount(0)

  const choice = ORBS.find(id => id !== (target.avatar as { character: string }).character)!
  await page.evaluate(([id, character]) => window.engram.botUpdate(id!, { avatar: { character: character as never } }), [target.id, choice])
  await expect.poll(async () => (await list(page)).find(b => b.id === target.id)?.avatar).toEqual({ character: choice })
  await own(target.id, rowAvatar(page, target.id), 40)
  await own(target.id, empty, 72)

  const photo = await room(app, PHOTO_ID)
  const view = photo.getByTestId('room-view')
  await expect(photo.getByTestId('bot-info-pane')).toHaveCount(0)
  await expect(view.getByText(/restore|photo|upload/i)).toHaveCount(0)
  await expect(view.locator('img[src*="bot-avatars"], img[src^="blob:"]')).toHaveCount(0)
  await own(PHOTO_ID, photo.locator('[data-testid="bot-empty"] > .avatar'), 72)
  await expect(page.locator(`[data-testid="list-row-${PHOTO_ID}"] img[src*="bot-avatars"]`)).toHaveCount(0)
})
