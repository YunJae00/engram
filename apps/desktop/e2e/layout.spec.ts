import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { expandPreview, expectChatClear, openSettings, sendEngramEvent, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { createNote, initVault } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let page: Page
let list: Page
let scout: string
let release: string
const SITE = 'https://layout.example.com/'

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-layout-vault-')), userData = await mkdtemp(join(TMP, 'e2e-layout-userdata-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  await createNote(await initVault(vault, { git: false }), { body: '# Layout review\n\nA memory for the list.' })
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData,
      ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
    },
  })
  list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  ;[scout, release] = await list.evaluate(async () => {
    const ids: string[] = []
    for (const name of ['Research scout', 'Release planning', 'Product review', '팀 리서치와 제품 디자인 상세 검토']) {
      ids.push((await window.engram.botCreate({ name, purpose: 'A detailed project description that must stay on one line' })).id)
    }
    return ids
  }) as [string, string]
  page = await roomWindow(app, scout)
  await livePage()
})

test.afterAll(async () => {
  await app?.close()
})

async function livePage() {
  const size = { width: 1280, height: 720 }, lane = `bot-${scout}`
  const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x80), size).toPNG().toString('base64'), size)
  for (const event of [{ type: 'agent:live', on: true, url: SITE, lane }, { type: 'agent:frame', lane, url: SITE, data, ...size }]) await sendEngramEvent(app, event)
}

async function screenshot(name: string, shown: Page = page) {
  await shown.waitForTimeout(400)
  await writeFile(join(TMP, name), await windowPng(app, shown))
}

async function inRoom() {
  page = await roomWindow(app, scout)
  for (const id of ['app-sidebar', 'topbar', 'shell']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => scrollX)).toBe(0)
  await expect.poll(() => page.getByTestId('room-head').evaluate((node) => node.getBoundingClientRect().right <= innerWidth + 1)).toBe(true)
}

async function noMemoryScreens() {
  for (const shown of [list, page]) {
    for (const id of ['activity-list', 'list-view']) await expect(shown.getByTestId(id)).toHaveCount(0)
    await expect(shown.locator('.view-filter-bar')).toHaveCount(0)
  }
}

async function pageWork() {
  await livePage()
  for (const line of ['excel_write: sheet', 'open_page: page']) await sendEngramEvent(app, { type: 'bot:step', channel: `bot-${scout}`, line })
  await expandPreview(page)
}

async function openAndPutAwayPage(width: number) {
  const pane = page.getByTestId('web-pane')
  await page.getByTestId('work-panel-bigger').click()
  await expect(pane).toBeVisible()
  if (width >= 980) await page.getByTestId('web-pane-fold').click()
  else {
    await expect(pane).toHaveAttribute('data-mode', 'full')
    await page.getByTestId('web-pane-back').click()
    await expect(page.getByTestId('work-panel')).toHaveCount(0)
    await expectChatClear(page)
  }
  await expect(pane).toHaveCount(0)
}

test('shared headers and composers keep their rhythm at wide and compact sizes', async () => {
  for (const width of [1440, 948, 620]) {
    await inRoom()
    await page.setViewportSize({ width, height: 840 })
    const input = page.getByTestId('bots-input')
    await expect(input).toBeVisible()
    await input.fill('First line\nSecond line\nThird line')
    await expect(page.locator('.bots-head')).toHaveCount(0)
    await expect(page.getByTestId('room-head')).toHaveCSS('height', await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--title-height').trim()))
    await expect(page.getByTestId('room-head')).toContainText('Research scout')
    await expect(page.locator('.bots-write .chat-write')).toHaveCSS('border-radius', await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--radius-composer').trim()))
    await expect.poll(() => page.locator('.bots-write').evaluate((node) => {
      const box = node.getBoundingClientRect()
      const host = node.closest('.bots-chat')!.getBoundingClientRect()
      return Math.abs((box.left - host.left) - (host.right - box.right))
    })).toBeLessThanOrEqual(1)
    expect(await page.locator('.bots-chat').evaluate((node) => {
      const thread = node.querySelector('.bots-thread')!
      const style = getComputedStyle(thread)
      const content = thread.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      return Math.abs(node.querySelector('.bots-write')!.getBoundingClientRect().width - content)
    })).toBeLessThanOrEqual(1)
    await expect(page.getByTestId('composer-web')).toHaveCount(0)
    await pageWork()
    await expect(page.getByTestId('work-panel')).toHaveAttribute('data-mode', width >= 980 ? 'docked' : 'sheet')
    if (width >= 980) await page.getByTestId('work-panel-bigger').click()
    const pane = width >= 980 ? page.getByTestId('web-pane') : page.getByTestId('preview-card')
    await expect(pane).toBeVisible()
    if (width >= 980) {
      await expect(page.locator('.web-pane-inner')).toHaveCSS('border-radius', '0px')
      await expect(page.locator('.web-pane-inner')).toHaveCSS('border-top-width', '0px')
      await expect(page.locator('.web-pane-inner')).toHaveCSS('box-shadow', 'none')
      await expect(page.getByTestId('web-pane')).toHaveCSS('margin', '0px')
      await expect(page.getByTestId('web-pane')).toHaveCSS('box-shadow', 'none')
      await expect(page.locator('.web-pane-bar')).toHaveCSS('min-height', '44px')
    } else {
      await expect(pane).toBeVisible()
      await expect(page.getByTestId('live-address')).toHaveCount(0)
    }
    await screenshot(`release-112-web-flat-${width}.png`)
    if (width < 980) {
      await expect.poll(() => pane.evaluate((node) => {
        const pane = node.getBoundingClientRect()
        const host = node.closest('.bots-main')!
        const head = host.getBoundingClientRect()
        const chat = host.querySelector('.bots-chat')!.getBoundingClientRect()
        return pane.top >= head.top && pane.right <= head.right && Math.abs(chat.width - head.width) < 2
      })).toBe(true)
    }
    await page.getByTestId(width >= 980 ? 'web-pane-fold' : 'work-panel-close').click()
    await expect(pane).toHaveCount(0)
    await input.fill('')
    await noMemoryScreens()
  }
})

test('one conversation fills the window at every width and its page opens beside it or full, never in a split pane', async () => {
  for (const width of [2600, 1600, 620]) {
    await inRoom()
    await page.setViewportSize({ width, height: 920 })
    for (const count of [1, 2, 4]) await expect(page.getByTestId(`mission-layout-${count}`)).toHaveCount(0)
    await expect(page.locator('.mission-tile, .mini-chat')).toHaveCount(0)
    await expect(page.locator('.bots-chat')).toHaveCount(1)
    await expect(page.getByTestId('composer-web')).toHaveCount(0)
    await expect.poll(() => page.locator('.bots-chat').evaluate((node) => {
      const chat = node.getBoundingClientRect(), main = node.closest('.bots-main')!.getBoundingClientRect()
      const write = node.querySelector('.bots-write')!.getBoundingClientRect()
      return chat.left >= main.left && chat.right <= main.right + 1 && main.right <= innerWidth + 1 && write.left >= chat.left && write.right <= chat.right && write.bottom <= innerHeight + 1
    })).toBe(true)
    await pageWork()
    await screenshot(`single-chat-${width}.png`)
    await openAndPutAwayPage(width)
    await expect(page.getByTestId('mission-browser-dialog')).toHaveCount(0)
    await expect(page.getByTestId('bots-input')).toBeVisible()
  }
})

test('the page address keeps room to read and type at every page pane width, with every control inside the pane', async () => {
  const lane = `bot-${scout}`
  for (const [width, held] of [[1440, 0], [1000, 380], [340, 0]] as const) {
    await inRoom()
    await page.setViewportSize({ width, height: 760 })
    await page.evaluate((held) => held ? localStorage.setItem('engram.webpane.width', String(held)) : localStorage.removeItem('engram.webpane.width'), held)
    await pageWork()
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
    await page.getByTestId('work-panel-bigger').click()
    await expect(page.getByTestId('web-pane-stop')).toBeVisible()
    await expect.poll(() => page.getByTestId('web-pane').evaluate((pane) => {
      const bar = pane.querySelector('.web-pane-bar')!.getBoundingClientRect()
      const input = pane.querySelector<HTMLInputElement>('[data-testid="live-address"]')!
      const style = getComputedStyle(input)
      const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const outside = [...pane.querySelectorAll('.web-pane-bar button, .web-pane-bar input')].filter((node) => {
        const box = node.getBoundingClientRect()
        return box.width < 1 || box.left < bar.left - 1 || box.right > bar.right + 1
      }).length
      return { room: room >= 200, outside }
    })).toEqual({ room: true, outside: 0 })
    await screenshot(`web-pane-address-${width}.png`)
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: false })
    if (width >= 980) await page.getByTestId('web-pane-fold').click()
    else {
      await page.getByTestId('web-pane-back').click()
      await expect(page.getByTestId('work-panel')).toHaveCount(0)
    }
    await expect(page.getByTestId('web-pane')).toHaveCount(0)
  }
  await page.evaluate(() => localStorage.removeItem('engram.webpane.width'))
})

test('a page the bot opens shows its tabs with titles and a loading state until it loads, in both themes', async () => {
  const lane = `bot-${scout}`
  await inRoom()
  await page.setViewportSize({ width: 1440, height: 760 })
  await pageWork()
  await page.getByTestId('work-panel-bigger').click()
  const tabs = page.getByTestId('browser-tabs')
  const opened = (loading: boolean) => sendEngramEvent(app, { type: 'agent:tabs', lane, tabs: [{ id: 'one', url: 'https://ledger.example/', title: 'Quarterly ledger', active: false, loading: false }, { id: 'two', url: SITE, active: true, loading }] })
  await opened(true)
  await expect(tabs.locator('.browser-tab')).toHaveText(['Quarterly ledger', 'layout.example.com/'])
  await expect(tabs.locator('.browser-tab[aria-selected="true"]')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.browser-address-field')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.browser-address-field .computer-spinner')).toBeVisible()
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(value => window.engram.settingsSet({ theme: value }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await screenshot(`web-pane-tabs-loading-${theme}.png`)
  }
  await opened(false)
  await expect(page.locator('.browser-address-field')).toHaveAttribute('aria-busy', 'false')
  await expect(page.locator('.web-pane .computer-spinner')).toHaveCount(0)
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('agent:tab'); ipcMain.handle('agent:tab', (_e, ...picked: string[]) => { (globalThis as { picked?: string[] }).picked = picked }) })
  await tabs.getByRole('tab', { name: 'Quarterly ledger' }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as { picked?: string[] }).picked)).toEqual([lane, 'one'])
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('agent:go'); ipcMain.handle('agent:go', (_e, url: string) => { const held = globalThis as { gone?: string[] }; held.gone = [...(held.gone ?? []), url] }) })
  const address = page.getByTestId('live-address')
  const shown = (chosen: 'one' | 'two') => sendEngramEvent(app, { type: 'agent:tabs', lane, tabs: [{ id: 'one', url: 'https://ledger.example/', title: 'Quarterly ledger', active: chosen === 'one', loading: false }, { id: 'two', url: SITE, active: chosen === 'two', loading: false }] })
  await address.fill('harbour-notes.example/draft')
  await shown('one')
  await expect(address).not.toHaveValue('harbour-notes.example/draft')
  await address.fill('ledger-notes.example/b')
  await address.press('Enter')
  await expect.poll(() => app.evaluate(() => (globalThis as { gone?: string[] }).gone)).toEqual(['https://ledger-notes.example/b'])
  await shown('two')
  await expect(address).toHaveValue('harbour-notes.example/draft')
  await shown('one')
  await expect(address).not.toHaveValue(/harbour-notes|ledger-notes/)
  await page.mouse.move(0, 0)
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(value => window.engram.settingsSet({ theme: value }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await screenshot(`web-pane-tabs-${theme}.png`)
  }
  await sendEngramEvent(app, { type: 'agent:tabs', lane, tabs: [] })
  await expect(tabs).toHaveCount(0)
  await page.getByTestId('web-pane-fold').click()
  await expect(page.getByTestId('web-pane')).toHaveCount(0)
})

test('a narrow browser panel full of pages keeps every tab label readable and scrolls the row to the chosen page', async () => {
  const lane = `bot-${scout}`
  await inRoom()
  await page.setViewportSize({ width: 1440, height: 760 })
  await page.evaluate(() => localStorage.setItem('engram.webpane.width', '380'))
  await pageWork()
  await page.getByTestId('work-panel-bigger').click()
  const row = page.getByTestId('browser-tabs')
  const pages = (active: number) => sendEngramEvent(app, { type: 'agent:tabs', lane, tabs: Array.from({ length: 8 }, (_, at) => ({ id: `p${at}`, url: `https://shelf${at}.example/`, title: `Harbour almanac volume ${at + 1}`, active: at === active, loading: false })) })
  const shown = () => row.evaluate((node) => {
    const box = node.getBoundingClientRect()
    const chosen = node.querySelector('[aria-selected="true"]')!.getBoundingClientRect()
    return {
      narrowest: Math.min(...[...node.querySelectorAll('.browser-tab > span')].map(label => label.getBoundingClientRect().width)),
      scrolls: node.scrollWidth > node.clientWidth && getComputedStyle(node).overflowX === 'auto',
      inside: chosen.left >= box.left - 1 && chosen.right <= box.right + 1,
    }
  })
  await pages(7)
  await expect(row.locator('.browser-tab')).toHaveCount(8)
  await expect.poll(shown).toEqual({ narrowest: expect.any(Number), scrolls: true, inside: true })
  expect((await shown()).narrowest).toBeGreaterThanOrEqual(72)
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(value => window.engram.settingsSet({ theme: value }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await screenshot(`web-pane-tabs-eight-${theme}.png`)
  }
  await pages(0)
  await expect.poll(shown).toMatchObject({ inside: true })
  await sendEngramEvent(app, { type: 'agent:tabs', lane, tabs: [] })
  await page.getByTestId('web-pane-fold').click()
  await page.evaluate(() => localStorage.removeItem('engram.webpane.width'))
})

test('the conversation draws nothing for a working bot: one status line above the input names it beside three moving dots, with no face, no row and no answer card in the thread', async () => {
  await inRoom()
  await page.setViewportSize({ width: 1600, height: 920 })
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('chat:send'); ipcMain.handle('chat:send', () => undefined) })
  const thread = page.getByTestId('bots-thread')
  await page.getByTestId('bots-input').fill('Review the project')
  await page.getByTestId('bots-input').press('Enter')
  const status = page.locator('.bots-write').getByTestId('bots-typing')
  await expect(status).toBeVisible()
  await expect(status).toHaveText('Research scout is typing')
  await expect(status.getByTestId('activity-names')).toHaveText('Research scout')
  await expect(status.getByTestId('activity-label')).toHaveText('is typing')
  const dots = status.locator('.activity-dots i')
  await expect(dots).toHaveCount(3)
  for (const dot of await dots.all()) await expect(dot).toHaveCSS('animation-name', 'dot-wave')
  await expect(status.locator('.avatar')).toHaveCount(0)
  await expect(thread.getByTestId('bots-typing')).toHaveCount(0)
  await expect(thread.locator('.bubble-turn.live, .avatar[data-state="thinking"], .avatar[data-state="working"]')).toHaveCount(0)
  await expect(thread.locator('.bubble-msg.assistant')).toHaveCount(0)
  await expect(thread.locator('.answer-actions')).toHaveCount(0)
  await screenshot('chat-thinking.png')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(dots.first()).toHaveCSS('animation-name', 'none')
  await expect(status).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.getByTestId('bots-input-stop').click()
  await expect(page.getByTestId('bots-input-stop')).toHaveCount(0)
})

test('settings rows share an inset without nested modal padding or a footer', async () => {
  for (const width of [1280, 620]) {
    await list.setViewportSize({ width, height: 720 })
    await openSettings(app)
    await expect(page.getByTestId('settings-view')).toHaveCount(0)
    await expect(list.getByTestId('ai-check-filing')).toBeVisible()
    await expect(list.getByRole('region', { name: 'Filing model', exact: true })).toHaveCount(0)
    await expect(list.getByRole('region', { name: 'New conversation model', exact: true })).toHaveCount(0)
    await expect(list.locator('.settings-sheet .dialog-actions')).toHaveCount(0)
    const box = list.getByTestId('settings-view')
    for (const side of ['padding-left', 'padding-right', 'padding-bottom']) await expect(box).toHaveCSS(side, '0px')
    await expect.poll(() => box.evaluate((node) => {
      const scroll = node.querySelector('.settings-panel')!
      const inset = (element: Element) => element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft)
      const groups = ['settings-theme', 'settings-shortcut', 'settings-start-fresh', 'settings-about'].map((id) => node.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect())
      const test = node.querySelector('[data-testid="ai-check-filing"]')!.closest('.settings-section')!.getBoundingClientRect()
      return {
        contentAligned: Math.abs(inset(scroll) - groups[0]!.left) <= 1,
        fieldsAligned: groups.every((group) => Math.abs(group.width - test.width) <= 1),
        columnsAligned: groups.every((group) => Math.abs(group.left - test.left) <= 1),
        fitsWidth: test.right <= node.getBoundingClientRect().right,
        fitsHeight: node.getBoundingClientRect().bottom <= innerHeight,
      }
    })).toEqual({ contentAligned: true, fieldsAligned: true, columnsAligned: true, fitsWidth: true, fitsHeight: true })
    await list.keyboard.press('Escape')
    await expect(list.getByTestId('settings-view')).toHaveCount(0)
  }
})

test('the chat keeps a usable preview and input instead of clipping at narrow widths', async () => {
  for (const [width, height] of [[1600, 840], [948, 760], [620, 720]]) {
    await inRoom()
    await page.setViewportSize({ width: width!, height: height! })
    await expect(page.locator('.mission-tile, .mini-chat')).toHaveCount(0)
    await pageWork()
    await expect.poll(() => page.locator('.bots-main').evaluate((main) => {
      const all = main.getBoundingClientRect(), bounds = main.querySelector('.bots-chat')!.getBoundingClientRect()
      const panel = main.querySelector<HTMLElement>('[data-testid="work-panel"]')!, side = panel.getBoundingClientRect()
      const preview = panel.querySelector('[data-testid="preview-card"]')!.getBoundingClientRect()
      const input = main.querySelector('[data-testid="bots-input"]')!.getBoundingClientRect()
      return preview.width >= 140 && preview.left >= side.left && preview.right <= side.right && preview.bottom <= side.bottom
        && side.left >= all.left && side.right <= all.right + 1 && side.bottom <= innerHeight + 1
        && (panel.dataset.mode === 'sheet' || side.left >= bounds.right - 1)
        && input.width >= 120 && input.left >= bounds.left && input.right <= bounds.right
        && bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight + 1
    })).toBe(true)
    await screenshot(`chat-layout-${width}.png`)
    await page.getByTestId('work-panel-close').click()
    await expect(page.getByTestId('bots-input')).toBeEditable()
    await page.getByTestId('bots-input').click()
  }
})

test('the draft survives opening and putting away the page and opening another chat window', async () => {
  for (const width of [2600, 1600, 948, 620]) {
    await inRoom()
    await page.setViewportSize({ width, height: 840 })
    for (const index of [0, 1]) await expect(page.getByTestId(`mission-chat-toggle-${index}`)).toHaveCount(0)
    const input = page.getByTestId('bots-input')
    await input.fill('Keep this draft 한글')
    await pageWork()
    await openAndPutAwayPage(width)
    await expect(input).toBeVisible()
    await expect(input).toHaveValue('Keep this draft 한글')
    await expect(page.getByTestId('mission-add-menu')).toHaveCount(0)
    await expect((await roomWindow(app, release)).getByTestId('bots-input')).toHaveValue('')
    await inRoom()
    await expect(page.getByTestId('bots-input')).toHaveValue('Keep this draft 한글')
    await page.getByTestId('bots-input').fill('')
  }
  await pageWork()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('work-panel')).toHaveCSS('animation-name', 'none')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.getByTestId('work-panel-close').click()
  await expect(page.getByTestId('preview-card')).toHaveCount(0)
})

test('the last answer stays above the composer and its soft scroll edge as the draft grows', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', () => ({ ok: true }))
  })
  await inRoom()
  await page.setViewportSize({ width: 620, height: 720 })
  const input = page.getByTestId('bots-input')
  await input.fill('Show a detailed review')
  await input.press('Enter')
  await expect(page.getByTestId('bots-input-stop')).toBeVisible()
  await sendEngramEvent(app, {
    type: 'chat:done', channel: `bot-${scout}`,
    text: Array.from({ length: 28 }, (_, i) => `Review item ${i + 1}: spacing, typography and page alignment.`).join('\n\n') + '\n\nFinal visible line.',
  })
  await expect(page.locator('.bots-thread')).toContainText('Final visible line.')
  await expect.poll(() => page.locator('.bots-thread').evaluate((node) => {
    const answers = node.querySelectorAll('.bubble-msg.assistant')
    return Math.round(answers[answers.length - 1]!.getBoundingClientRect().top - node.getBoundingClientRect().top)
  }), 'a long answer stops when its top reaches the top of the thread').toBe(0)
  await page.getByTestId('room-jump').click()
  for (const draft of ['', 'One\nTwo\nThree\nFour\nFive\nSix']) {
    await input.fill(draft)
    await screenshot(draft ? 'conversation-growing.png' : 'conversation-answer.png')
    await expect.poll(() => page.locator('.bots-thread').evaluate((node) => {
      const answers = node.querySelectorAll('.bubble-msg.assistant')
      const last = answers[answers.length - 1]!.querySelector('p:last-child')!
      const line = last.getBoundingClientRect()
      const thread = node.getBoundingClientRect()
      const composer = node.closest('.bots-chat')!.querySelector('.bots-write')!.getBoundingClientRect()
      return {
        aboveFade: line.bottom <= thread.bottom - 18, aboveComposer: line.bottom < composer.top, insideThread: line.top >= thread.top,
        line: { top: line.top, bottom: line.bottom }, thread: { top: thread.top, bottom: thread.bottom },
        scrollTop: node.scrollTop, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
      }
    })).toMatchObject({ aboveFade: true, aboveComposer: true, insideThread: true })
  }
  await screenshot('conversation-compact.png')
  await page.locator('.bots-thread').evaluate((node) => { node.scrollTop = 0 })
  await expect.poll(() => page.locator('.bots-thread').evaluate((node) => node.scrollTop)).toBe(0)
  await input.fill('Reading an earlier answer')
  await expect.poll(() => page.locator('.bots-thread').evaluate((node) => node.scrollTop)).toBe(0)
  await input.fill('')
  await noMemoryScreens()
  await screenshot('list-compact.png', list)
})

test('tool activity follows smoothly, readers keep their place, and sending returns to the newest turn', async () => {
  await inRoom()
  const thread = page.locator('.bots-thread'), input = page.getByTestId('bots-input')
  await input.fill('Continue with a new task')
  await input.press('Enter')
  await expect(thread).toHaveAttribute('data-room', scout)
  await expect.poll(() => thread.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThanOrEqual(2)
  await thread.evaluate(node => {
    const work = document.createElement('ol')
    work.dataset.scrollFixture = 'work'
    work.style.height = '1000px'
    work.textContent = 'Tool activity grew'
    node.append(work)
  })
  await expect.poll(() => thread.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThanOrEqual(2)
  await thread.evaluate(node => { node.scrollTop = 100 })
  await expect.poll(() => thread.evaluate(node => node.scrollTop)).toBe(100)
  await thread.evaluate(node => { (node.querySelector('[data-scroll-fixture]') as HTMLElement).style.height = '1800px' })
  await expect.poll(() => thread.evaluate(node => node.scrollTop)).toBe(100)
  await sendEngramEvent(app, { type: 'chat:done', channel: `bot-${scout}`, text: 'The task ended.' })
  await expect(page.getByTestId('bots-input-stop')).toHaveCount(0)
  await thread.evaluate(node => { node.scrollTop = 100 })
  await input.fill('One more task')
  await input.press('Enter')
  await expect.poll(() => thread.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThanOrEqual(2)
  await sendEngramEvent(app, { type: 'chat:done', channel: `bot-${scout}`, text: 'Finished.' })
  await thread.evaluate(node => node.querySelector('[data-scroll-fixture]')?.remove())
})

test('a long bot list scrolls inside the list window and leaves the last bot reachable', async () => {
  await list.evaluate(async () => {
    for (let i = 1; i <= 12; i++) await window.engram.botCreate({ name: `Extra project ${i}`, purpose: '' })
  })
  await list.setViewportSize({ width: 380, height: 640 })
  const mine = list.getByTestId('list-section-mine')
  await expect(mine.locator('.list-row-name', { hasText: /^Extra project / })).toHaveCount(12)
  await expect.poll(() => list.locator('.list-body').evaluate((node) => {
    const box = node.getBoundingClientRect()
    return node.scrollHeight > node.clientHeight && box.bottom <= innerHeight && box.left >= 0
  })).toBe(true)
  const last = mine.locator('.list-row').last()
  const [id, name] = await last.evaluate((node) => [node.getAttribute('data-testid')!.replace(/^list-row-/, ''), node.querySelector('.list-row-name')!.textContent!])
  await last.locator('button').click()
  await expect(last).toBeInViewport()
  const room = await roomWindow(app, id!)
  const empty = room.getByTestId('bot-empty')
  await expect(empty.or(room.locator('.bots-thread .bubble-msg').first())).toBeVisible()
  if (await empty.isVisible()) await expect(empty).toContainText(name!)
  await expect(room.getByTestId('room-head')).toContainText(name!)
  await expect(room.getByTestId('bots-input')).toBeEditable()
})
