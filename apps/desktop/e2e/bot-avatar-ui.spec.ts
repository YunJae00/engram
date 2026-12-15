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
const rowFace = (id: string) => row(id).locator('.avatar')

async function square(locator: Locator, side: number): Promise<void> {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  expect(Math.abs(box!.width - side)).toBeLessThanOrEqual(1)
  expect(Math.abs(box!.height - side)).toBeLessThanOrEqual(1)
}

async function still(avatar: Locator): Promise<string> {
  const art = avatar.locator('[data-art]')
  await expect(art).toBeVisible()
  await expect.poll(() => art.evaluate(node => !(node instanceof HTMLImageElement) || (node.complete && node.naturalWidth > 0))).toBe(true)
  await expect(avatar.locator('canvas, .bot-orb')).toHaveCount(0)
  expect(await avatar.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0)
  return (await art.getAttribute('src')) ?? (await avatar.getAttribute('data-face'))!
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

  test('an empty room shows its bot at 72px as one still picture', async () => {
    const page = await room('vis-new')
    const avatar = page.locator('[data-testid="bot-empty"] > .avatar[data-size="72"]')
    await expect(avatar).toBeVisible()
    await square(avatar, 72)
    await still(avatar)
    await expect(page.locator('[data-testid="bot-empty"] .avatar')).toHaveCount(1)
    await expect(page.locator('[data-testid="bot-empty"] [data-icon="bot-face"]')).toHaveCount(0)
  })

  test('list rows show 40px still faces with no activity icon', async () => {
    const avatar = rowFace('vis-chat')
    await expect(avatar).toBeVisible()
    await square(avatar, 40)
    await still(avatar)
    await expect(row('vis-chat').locator('.avatar-primary, .bot-activity-icon')).toHaveCount(0)
    await expect(list.locator('[data-testid="list-section-mine"] .avatar:not([data-face="mascot"], [data-face="picture"])')).toHaveCount(0)
    await expect(list.locator('[data-testid="list-section-mine"] [data-icon="bot-face"]')).toHaveCount(0)
  })

  test('a working bot says so in its room while the faces stay still', async () => {
    const page = await room('vis-budget')
    const head = page.getByTestId('room-head').locator('.avatar')
    await expect(head).toBeVisible()
    await square(head, 20)
    const before = [await still(head), await still(rowFace('vis-budget'))]
    await emit('vis-budget', true)
    await expect(page.getByTestId('bots-input-stop')).toBeVisible()
    await expect(page.getByTestId('room-head')).toHaveText('Budget review')
    expect([await still(head), await still(rowFace('vis-budget'))]).toEqual(before)
    await emit('vis-budget', false)
    await expect(page.getByTestId('bots-input-stop')).toHaveCount(0)
  })

  test('the lead comes first in My bots and a failed run leaves its room quiet', async () => {
    await expect(list.locator('[data-testid="list-section-mine"] .list-row').first()).toHaveAttribute('data-testid', 'list-row-vis-primary')
    await still(rowFace('vis-primary'))
    const page = await room('vis-primary')
    await emit('vis-primary', true)
    await expect(page.getByTestId('bots-input-stop')).toBeVisible()
    await sendEngramEvent(app!, { type: 'chat:error', channel: 'bot-vis-primary', message: 'Could not finish' })
    await emit('vis-primary', false)
    await expect(page.getByTestId('bots-input-stop')).toHaveCount(0)
    await expect(page.getByTestId('bots-typing')).toHaveCount(0)
    await still(page.getByTestId('room-head').locator('.avatar'))
  })

  test('a picture is re-made before it is kept and shows in the row, the room head and the empty room; a preset tint draws the mascot on its colour', async () => {
    const picture = await app!.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(300 * 200 * 4, 120), { width: 300, height: 200 }).toDataURL())
    await list.evaluate(([id, image]) => window.engram.botUpdate(id!, { avatar: { image: image! } }), ['vis-new', picture])
    await expect.poll(async () => ((await list.evaluate(() => window.engram.botsList())).find(one => one.id === 'vis-new')?.avatar as { image?: string } | undefined)?.image ?? '').toMatch(/^data:image\/jpeg;base64,/)
    const stored = ((await list.evaluate(() => window.engram.botsList())).find(one => one.id === 'vis-new')!.avatar as { image: string }).image
    expect(stored).not.toBe(picture)
    await expect(rowFace('vis-new').locator('[data-art]')).toHaveAttribute('src', stored)
    const page = await room('vis-new')
    await expect(page.locator('[data-testid="bot-empty"] .avatar [data-art]')).toHaveAttribute('src', stored)
    expect(await page.locator('[data-testid="bot-empty"] .avatar [data-art]').evaluate((node: HTMLImageElement) => [node.naturalWidth, node.naturalHeight])).toEqual([128, 128])
    await expect(list.evaluate(() => window.engram.botUpdate('vis-new', { avatar: { image: 'data:image/svg+xml;base64,PHN2Zz4=' } }))).rejects.toThrow()
    await list.evaluate(() => window.engram.botUpdate('vis-chat', { avatar: { tint: 4 } }))
    await expect(rowFace('vis-chat')).toHaveAttribute('data-hue', '4')
    expect(await still(rowFace('vis-chat'))).toBe('mascot')
  })

  test('avatars come back after a reload', async () => {
    await list.reload()
    await expect(list.getByTestId('list-window')).toBeVisible()
    await still(rowFace('vis-chat'))
    const page = await room('vis-new')
    await page.reload()
    await still(page.locator('[data-testid="bot-empty"] .avatar'))
  })
})
