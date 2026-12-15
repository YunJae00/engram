import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, openSettings, sendEngramEvent, windowPng, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const SHOTS = fileURLToPath(new URL('../../../tmp/visual/rd-apple-white-larger-faces/', import.meta.url))
const TOKENS = ['--bg-window', '--bg-raised', '--fill-card', '--text', '--text-2', '--accent', '--on-accent', '--danger-text'] as const
type Tone = Record<typeof TOKENS[number], string>
const CLEAR = 'rgba(0, 0, 0, 0)'

async function tone(page: Page): Promise<Tone> {
  return page.evaluate(tokens => Object.fromEntries(tokens.map(token => {
    const probe = document.body.appendChild(document.createElement('i'))
    probe.style.color = `var(${token})`
    const color = getComputedStyle(probe).color
    probe.remove()
    return [token, color]
  })), [...TOKENS]) as Promise<Tone>
}
const LAST = '로컬 데스크톱 에이전트는 이미 로그인된 환경을 그대로 쓸 수 있어요.'
const DRAFT = '레이아웃을 바꿔도 남아 있어야 하는 초안'

type Box = { left: number; top: number; right: number; bottom: number }
const overlaps = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter(one => one.effect?.getComputedTiming().endTime !== Infinity).map(one => one.finished.catch(() => undefined))).then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))))

test('messenger screen finish and empty state', async () => {
  test.setTimeout(240_000)
  await mkdir(SHOTS, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'tone-screens-'))
  const userData = await mkdtemp(join(TMP, 'tone-screens-user-'))
  let app: ElectronApplication | undefined
  try {
    const paths = await initVault(vault, { git: false })
    await resetBotsToV2(paths)
    const start = Date.now() - 3_600_000
    const chat = await createBot(paths, { name: '뉴스 정리' }, new Date(start))
    const turns: Array<[role: 'user' | 'assistant', text: string]> = [['user', '이번 주 AI 에이전트 뉴스 정리해줘'], ['assistant', '이번 주 주요 소식 세 가지예요.'], ['user', '2번 좀 더 자세히'], ['assistant', LAST]]
    for (const [index, [role, text]] of turns.entries()) await appendBotTurn(paths, chat.id, { role, text, at: new Date(start + index * 60_000).toISOString() })
    const failing = await createBot(paths, { name: '오류 대화' }, new Date(start + 1000))
    await appendBotTurn(paths, failing.id, { role: 'user', text: '요약해줘', at: new Date(start + 600_000).toISOString() })
    await appendBotTurn(paths, failing.id, { role: 'assistant', text: '[codex] {"type":"error","error":{"message":"The service is busy right now."}}', at: new Date(start + 660_000).toISOString() })
    const plain = await createBot(paths, { name: '빈 대화' }, new Date(start + 2000))
    const research = await createBot(paths, { name: '리서치' }, new Date(start + 3000))
    app = await electron.launch({
      args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
      env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_BROWSER_EXTERNAL: '1' },
    })
    const list = await listWindow(app)
    await expect(list.getByTestId('list-window')).toBeVisible()
    await list.evaluate(id => window.engram.botUpdate(id, { label: '자료 조사', templateId: 'research' }), research.id)
    const shot = async (page: Page, name: string) => {
      await settle(page)
      await writeFile(join(SHOTS, name), await windowPng(app!, page))
    }
    const open = async (id: string) => {
      const page = await roomWindow(app!, id)
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await windowSize(app!, page, 1360, 860)
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1360, 860])
      return page
    }

    const page = await open(chat.id)
    const thread = page.locator('.bots-thread')
    await expect(thread).toContainText(LAST)
    await shot(page, 'room-chat-input.png')
    const tokens = await tone(page)
    const radius = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--radius-bubble').trim())
    expect(radius).toMatch(/^\d+px$/)
    const bubbles = await page.evaluate(() => {
      const view = document.querySelector('.bots-thread')!.getBoundingClientRect()
      const read = (node: Element) => { const style = getComputedStyle(node), box = node.getBoundingClientRect(); return { background: style.backgroundColor, color: style.color, radius: style.borderTopLeftRadius, leftGap: box.left - view.left, rightGap: view.right - box.right } }
      return { user: [...document.querySelectorAll('.bots-thread .bubble-msg.user')].map(read), assistant: [...document.querySelectorAll('.bots-thread .bubble-msg.assistant')].map(read) }
    })
    expect(bubbles.user.length).toBe(2)
    expect(bubbles.assistant.length).toBe(2)
    for (const one of bubbles.user) {
      expect(one).toMatchObject({ background: tokens['--accent'], color: tokens['--on-accent'], radius })
      expect(one.rightGap, 'user bubbles sit on the right').toBeLessThan(one.leftGap)
    }
    for (const one of bubbles.assistant) {
      expect(one, 'answers sit in a card with the text colour').toMatchObject({ background: tokens['--fill-card'], color: tokens['--text'], radius })
      expect(one.leftGap, 'answers sit on the left').toBeLessThan(one.rightGap)
    }

    const size = { width: 1280, height: 720 }
    const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x80), size).toPNG().toString('base64'), size)
    const lane = `bot-${chat.id}`
    for (const event of [{ type: 'bot:working', channel: lane, working: true }, { type: 'bot:step', channel: lane, line: 'read_open_page: news.example.com' }, { type: 'agent:live', on: true, url: 'https://news.example.com/', lane }, { type: 'agent:frame', lane, url: 'https://news.example.com/', data, ...size }]) await sendEngramEvent(app, event)
    const panel = page.getByTestId('work-panel')
    await expect(panel).toHaveAttribute('data-mode', 'docked')
    const card = panel.getByTestId('preview-card')
    await expect(card).toBeVisible()
    await expect(card.locator('canvas')).toHaveAttribute('data-painted', '', { timeout: 15_000 })
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    const live = await page.evaluate(() => {
      const rect = (node: Element) => { const one = node.getBoundingClientRect(); return { left: one.left, top: one.top, right: one.right, bottom: one.bottom } }
      const panel = document.querySelector('[data-testid="work-panel"]')!, card = panel.querySelector('[data-testid="preview-card"]')!
      const composer = document.querySelector('[data-testid="bots-input"]')!.closest('.chat-write')!
      const last = [...document.querySelectorAll('.bots-thread .bubble-msg')].at(-1)!
      const style = getComputedStyle(panel), root = getComputedStyle(document.documentElement)
      return { background: style.backgroundColor, faces: panel.querySelectorAll('.avatar, .preview-card-stage img').length, motion: { name: style.animationName, duration: style.animationDuration, timing: style.animationTimingFunction, slow: root.getPropertyValue('--motion-slow').trim(), ease: root.getPropertyValue('--ease').trim() }, card: rect(card), panel: rect(panel), composer: rect(composer), last: rect(last) }
    })
    expect(live.background).toBe(tokens['--bg-window'])
    expect(live.faces, 'the panel shows the screen and no face or image file').toBe(0)
    expect(overlaps(live.panel, live.composer), 'the work panel leaves the composer clear').toBe(false)
    expect(overlaps(live.card, live.last), 'the live card leaves the last message clear').toBe(false)
    expect(live.motion.name).toBe('enter-side')
    expect(parseFloat(live.motion.duration) * 1000).toBe(parseFloat(live.motion.slow))
    expect(live.motion.timing.replace(/\s/g, '')).toBe(live.motion.ease.replace(/\s/g, ''))
    const curve = live.motion.timing.match(/-?\d*\.?\d+/g)!.map(Number)
    expect(curve[1]! >= 0 && curve[1]! <= 1 && curve[3]! >= 0 && curve[3]! <= 1, 'the panel has no overshoot').toBe(true)
    await shot(page, 'live-card.png')

    const failed = await open(failing.id)
    const error = failed.getByTestId('bubble-failed')
    await expect(error).toBeVisible()
    await expect(failed.locator('.bots-thread .bubble-msg.assistant')).toHaveCount(0)
    const errorStyle = await error.evaluate(node => ({ color: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor, line: getComputedStyle(node.querySelector('p')!).color, extras: node.querySelectorAll('.answer-error-heading, details').length, actions: [...node.querySelectorAll('button')].map(one => one.dataset['testid']) }))
    expect(errorStyle).toEqual({ color: tokens['--danger-text'], background: CLEAR, line: tokens['--danger-text'], extras: 0, actions: ['bubble-resend'] })
    await shot(failed, 'error-card.png')

    const emptyState = async (id: string, lines: string[]) => {
      const room = await open(id)
      const empty = room.locator('[data-testid="bots-thread"] [data-testid="bot-empty"]')
      await expect(empty).toBeVisible()
      const seen = await empty.evaluate(node => {
        const shown = (one: Element) => { const box = one.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(one).visibility !== 'hidden' }
        const texts = [...node.querySelectorAll('h2, p, button')].filter(shown)
        const avatar = node.querySelector('.avatar')!.getBoundingClientRect()
        return { texts: texts.map(one => one.textContent), color: texts[0] && getComputedStyle(texts[0]).color, faces: [...node.querySelectorAll('.avatar')].filter(shown).length, faceSize: avatar.width, chatFace: Number(getComputedStyle(document.documentElement).getPropertyValue('--avatar-gutter').replace('px', '')), lines: texts[0] ? Math.round(texts[0].getBoundingClientRect().height / parseFloat(getComputedStyle(texts[0]).lineHeight)) : 0 }
      })
      expect(seen.texts, 'the name, its label when it has one, and no suggestion chips').toEqual(lines)
      expect(seen).toMatchObject({ color: tokens['--text'], faces: 1, lines: 1 })
      expect(seen.faceSize, 'the empty state face is larger than a chat face').toBeGreaterThanOrEqual(seen.chatFace * 2)
      await expect(empty.getByTestId('bot-empty-chip')).toHaveCount(0)
      await expect(room.getByTestId('bots-title-pill')).toHaveCount(0)
      await expect(room.getByTestId('bot-info-pane')).toHaveCount(0)
      await expect(room.locator('[data-testid="room-view"] [role="tab"]')).toHaveCount(0)
      await expect(room.locator('[data-testid="bots-thread"] [data-testid="bot-empty"] .avatar')).toHaveCount(1)
      return room
    }
    await shot(await emptyState(plain.id, ['빈 대화']), 'empty-plain.png')
    await shot(await emptyState(research.id, ['리서치', '자료 조사']), 'empty-research.png')

    await list.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    await openSettings(app)
    const settings = list.locator('[data-testid="settings-view"]')
    await shot(list, 'settings.png')
    await expect(settings.locator('.appearance-option > input:checked')).toHaveCount(1)
    const chosen = await settings.locator('.appearance-option:has(> input:checked)').evaluate(node => ({ name: getComputedStyle(node.querySelector('.appearance-name')!).color, ring: getComputedStyle(node.querySelector('.appearance-preview')!).boxShadow }))
    expect(chosen.name, 'the choice that is on is named in the text colour').toBe(tokens['--text'])
    expect(chosen.ring, 'the choice that is on is ringed in the text colour').toContain(tokens['--text'])
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('engines:states')
      ipcMain.handle('engines:states', (_event, ids?: string[]) => (ids ?? ['claude', 'codex']).map(id => ({ id, installed: true, loggedIn: id === 'codex', conclusive: true })))
      ipcMain.removeHandler('engines:logins')
      ipcMain.handle('engines:logins', () => [{ id: 'claude', phase: 'connected', canOpen: false }])
      ipcMain.removeHandler('accounts:states')
      ipcMain.handle('accounts:states', () => [{ id: 'system', provider: 'codex', name: 'System account', selected: true, installed: true, loggedIn: true, conclusive: true, healthy: true }])
    })
    await settings.getByTestId('brain-codex-accounts').click()
    const accounts = settings.getByTestId('accounts-codex')
    await expect(accounts).toBeVisible()
    await expect(list.locator('dialog')).toHaveCount(0)
    expect(await accounts.evaluate(node => [getComputedStyle(node).backgroundColor, getComputedStyle(node.querySelector('strong')!).color])).toEqual([tokens['--fill-card'], tokens['--text']])
    await shot(list, 'settings-dialog.png')
    await list.keyboard.press('Escape')
    await expect(accounts).toHaveCount(0)
    if (await settings.isVisible()) await settings.getByRole('button', { name: /^(Close settings|설정 닫기)$/ }).click()
    await expect(settings).toHaveCount(0)

    const before = await list.evaluate(() => window.engram.botsList().then(all => all.length))
    await list.getByTestId('list-plus').click()
    const menu = list.getByTestId('list-plus-menu')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem')).toHaveCount(2)
    await expect(list.getByTestId('create-bot-dialog')).toHaveCount(0)
    await expect(list.getByTestId('avatar-picker')).toHaveCount(0)
    await shot(list, 'plus-menu.png')
    await list.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    expect(await list.evaluate(() => window.engram.botsList().then(all => all.length))).toBe(before)

    await page.getByTestId('bots-input').fill(DRAFT)
    const rowFace = list.locator(`[data-testid="list-row-${chat.id}"] .avatar`)
    const rowAvatar = async () => { await expect(rowFace).toBeVisible(); return rowFace.locator('svg').evaluate(node => node.outerHTML) }
    const character = await rowAvatar()
    expect(character).toBeTruthy()
    for (const count of [1, 2, 4]) await expect(page.getByTestId(`mission-layout-${count}`)).toHaveCount(0)
    await expect(page.getByTestId('mission-control')).toHaveCount(0)
    await open(plain.id)
    expect(await rowAvatar()).toBe(character)
    expect(await open(chat.id)).toBe(page)
    await expect(page.getByTestId('bots-input')).toHaveValue(DRAFT)
    expect(await rowAvatar()).toBe(character)
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'the chat stays on the window ground, never black').not.toBe('rgb(0, 0, 0)')
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.room-window')!).backgroundColor)).toBe(tokens['--bg-window'])
    await shot(page, 'single-chat.png')
  } finally {
    await closeTestApp(app)
    await rm(vault, { recursive: true, force: true })
    await rm(userData, { recursive: true, force: true })
  }
})

test('onboarding keeps the cream surface', async () => {
  test.setTimeout(180_000)
  await mkdir(SHOTS, { recursive: true })
  const userData = await mkdtemp(join(TMP, 'tone-onboard-user-'))
  const parent = await mkdtemp(join(TMP, 'tone-onboard-'))
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      timeout: 90000,
      args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
      env: { ...process.env, ENGRAM_VAULT: '', ENGRAM_USERDATA: userData, ENGRAM_ONBOARD_ROOT: join(parent, 'Openus'), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_BROWSER_EXTERNAL: '0' },
    })
    const page = await listWindow(app, 90000)
    await expect(page.getByTestId('onboard-step-1')).toBeVisible({ timeout: 60000 })
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    const shot = async (name: string) => {
      await settle(page)
      await writeFile(join(SHOTS, name), await windowPng(app!, page))
    }
    const surface = async (primary: string) => {
      const seen = await page.evaluate(primary => {
        const card = document.querySelector('.onboard-card')!, button = document.querySelector(`[data-testid="${primary}"]`)!
        return { ground: getComputedStyle(card).backgroundColor, title: getComputedStyle(card.querySelector('h1')!).color, primary: getComputedStyle(button).backgroundColor }
      }, primary)
      const tokens = await tone(page)
      expect(seen).toEqual({ ground: tokens['--bg-raised'], title: tokens['--text'], primary: tokens['--accent'] })
    }
    await surface('onboard-ai-next')
    const boxes = await page.evaluate(() => {
      const rect = (node: Element) => { const one = node.getBoundingClientRect(); return { left: one.left, top: one.top, right: one.right, bottom: one.bottom } }
      const faces = [...document.querySelectorAll('.onboard-card .avatar')].filter(one => one.getBoundingClientRect().width > 0 && getComputedStyle(one).visibility !== 'hidden').map(rect)
      return { faces, primary: rect(document.querySelector('.onboard-actions > .primary')!) }
    })
    for (const face of boxes.faces) expect(overlaps(face, boxes.primary), 'a face never sits on the primary button').toBe(false)
    await shot('onboarding-connect.png')
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('engines:states')
      ipcMain.handle('engines:states', (_event, ids?: string[]) => (ids ?? ['claude', 'codex']).map(id => ({ id, installed: true, loggedIn: id === 'claude', conclusive: true })))
    })
    await sendEngramEvent(app, { type: 'engines:changed' })
    await expect(page.getByTestId('onboard-ai-next')).toBeEnabled()
    await page.getByTestId('onboard-ai-next').click()
    await expect(page.getByTestId('onboard-step-2')).toBeVisible()
    await page.getByTestId('onboard-name').fill('Yun')
    await surface('onboard-finish')
    await shot('onboarding-name.png')
  } finally {
    await closeTestApp(app)
    await rm(userData, { recursive: true, force: true })
    await rm(parent, { recursive: true, force: true })
  }
})
