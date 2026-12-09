import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent, windowSize, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const SHOTS = join(TMP, 'qa', 'icons')
const LEGACY = { character: '09-pill' }
let app: ElectronApplication | undefined
const dirs: string[] = []

async function launch(vault: string, profile: string): Promise<Page> {
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  return list
}

async function room(id: string): Promise<Page> {
  const page = await roomWindow(app!, id)
  await windowSize(app!, page, 1280, 800)
  return page
}

const rowAvatar = (page: Page, id: string) => page.locator(`[data-testid="list-row-${id}"] .avatar`)
const avatarOf = (page: Page, id: string) => page.evaluate(async id => (await window.engram.botsList()).find(bot => bot.id === id)?.avatar ?? null, id)

const animationsIn = (page: Page, selector: string) => page.evaluate(selector => {
  const roots = [...document.querySelectorAll(selector)]
  return document.getAnimations().filter(a => roots.some(root => root.contains((a.effect as KeyframeEffect | null)?.target ?? null))).map(a => ({
    css: a instanceof CSSAnimation,
    duration: Number((a.effect as KeyframeEffect).getTiming().duration),
    props: [...new Set((a.effect as KeyframeEffect).getKeyframes().flatMap(k => Object.keys(k)))].filter(k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)),
  }))
}, selector)

test.afterAll(async () => {
  await closeTestApp(app)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

test('mascot avatars: list rows, no chat header, picker or info pane, persistence across relaunch, and quiet motion', async () => {
  test.setTimeout(180_000)
  await mkdir(SHOTS, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-ux-icons-')), profile = await mkdtemp(join(TMP, 'e2e-ux-icons-profile-'))
  dirs.push(vault, profile)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const now = Date.now()
  const one = await createBot(paths, { name: 'Research' }, new Date(now - 3000))
  const two = await createBot(paths, { name: 'Writing' }, new Date(now - 2000))
  const old = await createBot(paths, { name: 'Legacy face' }, new Date(now - 1000))
  for (const [i, bot] of [one, two, old].entries()) await appendBotTurn(paths, bot.id, { role: 'user', text: 'Hello', at: new Date(now - 900 + i * 100).toISOString() })
  const file = join(paths.cache, 'bots.json')
  const stored = JSON.parse(await readFile(file, 'utf8')) as { bots: { id: string; avatar?: unknown }[] }
  stored.bots.find(bot => bot.id === old.id)!.avatar = LEGACY
  await writeFile(file, JSON.stringify(stored))
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))

  let list = await launch(vault, profile)
  const ids = [one.id, two.id, old.id]

  const face = (page: Page, id: string) => rowAvatar(page, id).locator('img').getAttribute('src')
  for (const id of ids) {
    const avatar = rowAvatar(list, id)
    await expect(avatar.locator('img')).toHaveCount(1)
    await expect(avatar).not.toHaveAttribute('data-hue')
    await expect(avatar.locator('canvas, svg, .bot-orb')).toHaveCount(0)
    expect(await avatar.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  }
  const mascot = await face(list, one.id)
  expect(mascot).toBeTruthy()
  expect(await face(list, old.id), 'a stored legacy face draws the mascot').toBe(mascot)
  await windowPng(app!, list.getByTestId('list-window'), join(SHOTS, 'list.png'))

  let page = await room(one.id)
  await expect(page.getByTestId('bots-thread')).toBeVisible()
  for (const id of ['bots-title-pill', 'bot-info-pane', 'bot-info-avatar', 'avatar-picker', 'create-bot-dialog']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.getByRole('radio')).toHaveCount(0)
  await list.getByTestId('list-plus').click()
  await expect(list.getByTestId('list-plus-menu').getByRole('menuitem')).toHaveCount(2)
  await expect(list.getByTestId('avatar-picker')).toHaveCount(0)
  await list.keyboard.press('Escape')

  const choice = 'orb-blue'
  await list.evaluate(([id, character]) => window.engram.botUpdate(id!, { avatar: { character: character as never } }), [one.id, choice])
  await expect.poll(() => avatarOf(list, one.id)).toEqual({ character: choice })
  expect(await face(list, one.id)).toBe(mascot)
  await expect(page.getByTestId('room-head').locator('.avatar img')).toHaveAttribute('src', mascot!)

  await closeTestApp(app)
  list = await launch(vault, profile)
  expect(await face(list, one.id)).toBe(mascot)
  expect(await avatarOf(list, one.id)).toEqual({ character: choice })
  expect(await avatarOf(list, old.id)).toEqual(LEGACY)
  expect(await face(list, old.id)).toBe(mascot)

  await list.emulateMedia({ reducedMotion: 'no-preference' })
  page = await room(two.id)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await sendEngramEvent(app!, { type: 'bot:working', channel: `bot-${two.id}`, working: true })
  await expect(page.getByTestId('bots-typing')).toBeVisible()
  await expect(page.getByTestId('room-status')).toHaveCount(0)
  await expect(page.locator('[data-testid="bots-typing"] .avatar')).toHaveCount(0)
  await expect(page.locator('[data-testid="room-head"] .avatar img')).toHaveCount(1)
  await expect(page.locator('[data-testid="room-head"] .avatar')).toHaveAttribute('data-size', '20')
  for (const id of ids) await expect(rowAvatar(list, id)).toHaveAttribute('data-size', '40')
  expect(await animationsIn(page, '.avatar'), 'a working room keeps its faces still').toEqual([])
  expect(await animationsIn(list, '.avatar'), 'list faces never animate').toEqual([])

  const mutations = await list.evaluate(() => new Promise<number>(done => {
    let count = 0
    const observer = new MutationObserver(found => { count += found.length })
    observer.observe(document.querySelector('[data-testid="list-section-mine"]')!, { subtree: true, childList: true, attributes: true, characterData: true })
    setTimeout(() => { observer.disconnect(); done(count) }, 1500)
  }))
  expect(mutations).toBe(0)
  const cpu: number[] = []
  for (let i = 0; i < 3; i++) {
    await list.waitForTimeout(1000)
    cpu.push(await app!.evaluate(({ app }) => Math.max(0, ...app.getAppMetrics().filter(one => one.type === 'Tab').map(one => one.cpu.percentCPUUsage))))
  }
  expect(Math.min(...cpu), `renderer cpu samples ${cpu.join(', ')}`).toBeLessThan(20)
  await sendEngramEvent(app!, { type: 'bot:working', channel: `bot-${two.id}`, working: false })

  const blank = await list.evaluate(async () => (await window.engram.botCreate({ name: 'Blank' })).id)
  page = await room(blank)
  const big = page.locator('[data-testid="bot-empty"] .avatar')
  const small = page.locator('[data-testid="room-head"] .avatar')
  await expect(big).toHaveAttribute('data-size', '72')
  await expect(small).toHaveAttribute('data-size', '20')
  await expect(big.locator('img')).toHaveAttribute('src', mascot!)
  await expect(small.locator('img')).toHaveAttribute('src', mascot!)
  await expect(big.locator('canvas, svg')).toHaveCount(0)
  const moving = () => page.evaluate(() => document.getAnimations().filter(a => (a.effect as KeyframeEffect | null)?.target?.closest('.avatar')).map(a => a.playState))
  for (const reducedMotion of ['reduce', 'no-preference'] as const) {
    await page.emulateMedia({ reducedMotion })
    await page.waitForTimeout(300)
    expect(await moving(), `faces under ${reducedMotion}`).toEqual([])
  }
  await big.evaluate(node => { node.dataset['probe'] = '1' })
  for (const px of [48, 32]) {
    await page.evaluate(([id, purpose]) => window.engram.botUpdate(id!, { purpose: purpose! }), [blank, `drawn at ${px}`])
    await expect.poll(() => list.evaluate(async id => (await window.engram.botsList()).find(bot => bot.id === id)?.purpose, blank)).toBe(`drawn at ${px}`)
    await expect(big).toHaveAttribute('data-probe', '1')
    await expect(big.locator('img')).toHaveAttribute('src', mascot!)
    expect(await moving()).toEqual([])
  }
})
