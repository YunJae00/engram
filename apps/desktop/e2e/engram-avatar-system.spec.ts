import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { initVault } from 'core'
import { characterIndex, ORBS, defaultCharacter, resolveCharacter } from '../../../packages/core/src/bot-character.js'
import { closeTestApp, windowSize } from './navigation.js'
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

const rowAvatar = (page: Page, id: string) => page.locator(`[data-testid="list-row-${id}"] .face-bot > .bot-avatar`)
const list = (page: Page) => page.evaluate(() => window.engram.botsList())

async function sharp(avatar: Locator, px: number) {
  const m = await avatar.evaluate(node => {
    const orb = node.querySelector('.bot-orb')!
    const a = node.getBoundingClientRect(), b = orb.getBoundingClientRect()
    let clipped = false
    for (let el = node.parentElement; el && el !== document.body; el = el.parentElement) {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el)
      if (s.overflow !== 'visible' && (b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.top < r.top - 0.5 || b.bottom > r.bottom + 0.5)) clipped = true
    }
    return { box: [a.width, a.height], orb: [b.width, b.height], layers: [...orb.querySelectorAll('svg')].map(svg => svg.getAttribute('class')), canvases: node.querySelectorAll('canvas').length, images: node.querySelectorAll('img').length, clipped, motion: orb.getAttribute('data-motion') }
  })
  expect(m.box).toEqual([px, px])
  expect(m.orb).toEqual([px, px])
  expect(m.layers).toEqual(['bot-orb-wave', 'bot-orb-work'])
  expect(m.canvases).toBe(0)
  expect(m.images).toBe(0)
  expect(m.clipped).toBe(false)
  return m.motion
}

test.afterEach(async () => {
  while (apps.length) await closeTestApp(apps.pop())
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test('8-orb assignment, faces on the list and in the room, and no picker or photo', async () => {
  const { app, page } = await launch()

  for (const id of [CHAT_ID, 'vis-budget', PHOTO_ID]) {
    await expect(rowAvatar(page, id)).toHaveAttribute('data-character', defaultCharacter(id))
    await expect(rowAvatar(page, id).locator('img')).toHaveCount(0)
  }

  const before = (await list(page)).length
  for (let i = 0; i < 5; i++) await page.evaluate(n => window.engram.botCreate({ name: `Chat ${n}` }), i)
  const bots = await list(page)
  expect(bots.length).toBe(before + 5)
  const made = bots.slice(-5)
  for (let i = 0; i < made.length; i++) {
    const prev = bots[bots.length - 5 + i - 1]!
    const expected = defaultCharacter(made[i]!.id, characterIndex(resolveCharacter(prev.id, prev.avatar)))
    expect(made[i]!.avatar).toEqual({ character: expected })
    expect(expected).not.toBe(resolveCharacter(prev.id, prev.avatar))
    await expect(rowAvatar(page, made[i]!.id)).toHaveAttribute('data-character', expected)
  }

  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible()
  for (const bot of made) await expect(rowAvatar(page, bot.id)).toHaveAttribute('data-character', (bot.avatar as { character: string }).character)
  expect((await list(page)).slice(-5).map(b => b.avatar)).toEqual(made.map(b => b.avatar))

  const target = made[2]!
  expect(await sharp(rowAvatar(page, target.id), 40)).toBe('idle')

  const chat = await room(app, target.id)
  const empty = chat.locator('[data-testid="bot-empty"] > .bot-avatar')
  await expect(empty).toHaveAttribute('data-character', (target.avatar as { character: string }).character)
  expect(await sharp(empty, 80)).not.toBe('static')
  expect(await sharp(chat.getByTestId('room-head').locator('.bot-avatar'), 32)).toBe('static')
  for (const id of ['bots-title-pill', 'bot-info-pane', 'bot-info-avatar', 'avatar-picker', 'create-bot-dialog']) await expect(chat.getByTestId(id)).toHaveCount(0)
  await expect(chat.getByTestId('room-view').getByRole('tab')).toHaveCount(0)
  await expect(chat.getByRole('radio')).toHaveCount(0)

  const choice = ORBS.find(id => id !== (target.avatar as { character: string }).character)!
  await page.evaluate(([id, character]) => window.engram.botUpdate(id!, { avatar: { character: character as never } }), [target.id, choice])
  await expect(rowAvatar(page, target.id)).toHaveAttribute('data-character', choice)
  await expect(empty).toHaveAttribute('data-character', choice)
  await expect.poll(async () => (await list(page)).find(b => b.id === target.id)?.avatar).toEqual({ character: choice })

  const photo = await room(app, PHOTO_ID)
  const view = photo.getByTestId('room-view')
  await expect(photo.getByTestId('bot-info-pane')).toHaveCount(0)
  await expect(view.getByText(/restore|photo|upload/i)).toHaveCount(0)
  await expect(view.locator('img[src*="bot-avatars"], img[src^="blob:"]')).toHaveCount(0)
  await expect(photo.locator('[data-testid="bot-empty"] > .bot-avatar')).toHaveAttribute('data-character', defaultCharacter(PHOTO_ID))
  await expect(page.locator(`[data-testid="list-row-${PHOTO_ID}"] img`)).toHaveCount(0)
})
