import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent, windowSize } from './navigation.js'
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

const rowAvatar = (page: Page, id: string) => page.locator(`[data-testid="list-row-${id}"] .face-bot > .bot-avatar`)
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

test('orb avatars: list rows, no chat header, picker or info pane, persistence across relaunch, and quiet motion', async () => {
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

  for (const id of ids) {
    const avatar = rowAvatar(list, id)
    await expect(avatar).toHaveAttribute('data-character', /^orb-/)
    await expect(avatar.locator('.bot-orb')).toHaveCount(1)
    await expect(avatar.locator('.bot-orb svg')).toHaveCount(2)
    await expect(avatar.locator('canvas')).toHaveCount(0)
    await expect(avatar.locator('img')).toHaveCount(0)
  }
  await expect(rowAvatar(list, old.id)).toHaveAttribute('data-character', 'orb-violet')
  await list.getByTestId('list-window').screenshot({ path: join(SHOTS, 'list.png') })

  let page = await room(one.id)
  await expect(page.getByTestId('bots-thread')).toBeVisible()
  for (const id of ['bots-title-pill', 'bot-info-pane', 'bot-info-avatar', 'avatar-picker', 'create-bot-dialog']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.getByRole('radio')).toHaveCount(0)
  await list.getByTestId('list-plus').click()
  await expect(list.getByTestId('list-plus-menu').getByRole('menuitem')).toHaveCount(2)
  await expect(list.getByTestId('avatar-picker')).toHaveCount(0)
  await list.keyboard.press('Escape')

  const current = await rowAvatar(list, one.id).getAttribute('data-character')
  const choice = (['orb-violet', 'orb-blue', 'orb-teal'] as const).find(orb => orb !== current)!
  await list.evaluate(([id, character]) => window.engram.botUpdate(id!, { avatar: { character: character as never } }), [one.id, choice])
  await expect.poll(() => avatarOf(list, one.id)).toEqual({ character: choice })
  await expect(rowAvatar(list, one.id)).toHaveAttribute('data-character', choice)
  await expect(page.getByTestId('room-head').locator('.bot-avatar')).toHaveAttribute('data-character', choice)

  await closeTestApp(app)
  list = await launch(vault, profile)
  await expect(rowAvatar(list, one.id)).toHaveAttribute('data-character', choice)
  expect(await avatarOf(list, one.id)).toEqual({ character: choice })
  expect(await avatarOf(list, old.id)).toEqual(LEGACY)
  await expect(rowAvatar(list, old.id)).toHaveAttribute('data-character', 'orb-violet')

  await list.emulateMedia({ reducedMotion: 'no-preference' })
  await list.evaluate(() => { document.documentElement.dataset['windowFocused'] = 'true' })
  page = await room(two.id)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => { document.documentElement.dataset['windowFocused'] = 'true' })
  await sendEngramEvent(app!, { type: 'bot:working', channel: `bot-${two.id}`, working: true })
  await expect(page.getByTestId('bots-typing')).toBeVisible()
  await expect(page.getByTestId('room-status')).toBeVisible()
  const typingFace = page.locator('[data-testid="bots-typing"] .bot-avatar .bot-orb')
  const headFace = page.locator('[data-testid="room-head"] .bot-avatar .bot-orb')
  for (const orb of [typingFace, headFace]) {
    await expect(orb).toHaveAttribute('data-motion', 'static')
    await expect(orb).toHaveAttribute('data-master', 'small')
    await expect(orb).not.toHaveAttribute('data-ripple')
  }
  for (const id of ids) {
    const orb = rowAvatar(list, id).locator('.bot-orb')
    await expect(orb).toHaveAttribute('data-motion', 'idle')
    await expect(orb).toHaveAttribute('data-master', 'full')
    await expect(orb).not.toHaveAttribute('data-ripple')
    await expect(rowAvatar(list, id).locator('.bot-orb-work')).toHaveCSS('opacity', '0')
  }
  expect(await animationsIn(page, '.bot-avatar'), 'a working room keeps its faces still').toEqual([])
  expect(await animationsIn(list, '.bot-avatar'), 'list faces never animate').toEqual([])

  await expect(list.locator('[data-testid="list-window"] .bot-orb[data-ripple]')).toHaveCount(0)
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
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => { document.documentElement.dataset['windowFocused'] = 'true' })
  const big = '[data-testid="bot-empty"] .bot-orb'
  const small = '[data-testid="room-head"] .bot-orb'
  await expect(page.locator(big)).toHaveAttribute('data-ripple', 'true')
  await expect(page.locator(`${big} canvas`)).toHaveCount(0)
  await expect(page.locator(small)).toHaveAttribute('data-master', 'small')
  const core = (selector: string) => page.evaluate(selector => document.querySelector(`${selector} .bot-orb-core`)!.getAttribute('d'), selector)
  const wave = (selector: string) => page.evaluate(selector => [...document.querySelectorAll(`${selector} path`)].map(path => path.getAttribute('d')).join('|'), selector)
  const [stillCore, fullStill, smallStart] = [await core(big), await wave(big), await core(small)]
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(() => core(big)).not.toBe(stillCore)
  expect(await core(small)).toBe(smallStart)
  await page.evaluate(() => { document.documentElement.dataset['windowFocused'] = 'false' })
  await page.waitForTimeout(150)
  const held = await core(big)
  await page.waitForTimeout(300)
  expect(await core(big)).toBe(held)
  expect(await page.evaluate(() => document.getAnimations().filter(a => (a.effect as KeyframeEffect | null)?.target?.closest('.bot-orb')).map(a => a.playState))).not.toContain('running')
  await page.evaluate(() => { document.documentElement.dataset['windowFocused'] = 'true' })

  const resize = async (px: number) => {
    await page.evaluate(px => { const avatar = document.querySelector<HTMLElement>('[data-testid="bot-empty"] .bot-avatar')!; avatar.style.width = avatar.style.height = `${px}px` }, px)
    await page.evaluate(([id, purpose]) => window.engram.botUpdate(id!, { purpose: purpose! }), [blank, `drawn at ${px}`])
  }
  const smallStill = await wave(small)
  expect(fullStill).not.toBe(smallStill)
  for (const [px, master, still] of [[48, 'full', fullStill], [32, 'small', smallStill]] as const) {
    await expect(page.locator(big)).toHaveAttribute('data-ripple', 'true')
    await expect.poll(() => wave(big)).not.toBe(fullStill)
    await resize(px)
    await expect(page.locator(big)).not.toHaveAttribute('data-ripple')
    await expect(page.locator(big)).toHaveAttribute('data-master', master)
    expect(await wave(big)).toBe(still)
    await page.waitForTimeout(300)
    expect(await wave(big)).toBe(still)
    await resize(64)
  }
  await expect(page.locator(big)).toHaveAttribute('data-ripple', 'true')
  await expect.poll(() => wave(big)).not.toBe(fullStill)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(() => core(big)).toBe(stillCore)
  await page.waitForTimeout(300)
  expect(await core(big)).toBe(stillCore)
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter(a => (a.effect as KeyframeEffect | null)?.target?.closest('.bot-avatar')).length)).toBe(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(() => core(big)).not.toBe(stillCore)
})
