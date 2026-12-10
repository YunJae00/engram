import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { closeTestApp, seededRoom, openSettings, sendEngramEvent, windowPng, windowSize } from './navigation.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'
import { appendBotTurn, createBot, createNote, initVault, recordBotSites, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
test.describe.configure({ mode: 'serial' })
const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const MOCK_DIR = fileURLToPath(new URL('../../../fixtures/mock-responses', import.meta.url))
const DEPLOY = 'What is our deploy procedure'
let app: ElectronApplication
let list: Page
let page: Page
let paths: VaultPaths
let deployId = ''
async function screenshot(name: string, target: Page = page) {
  await expect(target.locator('#boot')).toHaveCount(0)
  await target.emulateMedia({ reducedMotion: 'reduce' })
  await target.evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (Number.isFinite(animation.effect?.getTiming().iterations)) animation.finish()
    }
  })
  await target.waitForTimeout(400)
  await writeFile(join(REPO_TMP, name), await windowPng(app, target))
  await target.emulateMedia({ reducedMotion: 'no-preference' })
}
test.beforeAll(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  const root = await mkdtemp(join(REPO_TMP, 'e2e-bot-'))
  paths = await initVault(root, { git: false })
  await createNote(paths, { id: 'n-deploy-0001', body: '# Deploy procedure\n\nFully automated to production.' })
  const userData = await mkdtemp(join(REPO_TMP, 'e2e-chat-userdata-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  app = await electron.launch({
    args: [MAIN_ENTRY, '--no-sandbox'],
    env: {
      ...process.env,
      ENGRAM_VAULT: root,
      ENGRAM_USERDATA: userData,
      ENGRAM_NO_GIT: '1',
      ENGRAM_NO_AUTOTIDY: '1',
      ENGRAM_ENGINE: 'mock',
      ENGRAM_MOCK_DIR: MOCK_DIR,
      ENGRAM_HIDDEN: '1',
    },
  })
  list = await listWindow(app)
  list.on('pageerror', (err) => console.error('[renderer pageerror]', err))
})
test.afterAll(async () => {
  await closeTestApp(app)
})
test('create a bot, ask it, and watch the answer stream in', async () => {
  await expect(list.getByTestId('list-window')).toBeVisible()
  page = await seededRoom(app, DEPLOY)
  deployId = decodeURIComponent(page.url().split('#room/')[1]!)
  const composer = page.getByTestId('room-view').getByTestId('bots-input')
  await expect(composer).toBeVisible()
  await composer.fill('What is our deploy procedure?')
  await composer.press('Enter')
  await expect(page.getByTestId('room-head')).toContainText(DEPLOY)
  await expect(list.getByTestId(`list-row-${deployId}`)).toContainText(DEPLOY, { timeout: 60_000 })
  const answer = page.locator('[data-testid="room-view"] .bubble-msg.assistant').last()
  await expect(answer).toContainText('Record this if you want it kept', { timeout: 30_000 })
})
test('a reload keeps every chat, a new bot shows its room in the same window with no welcome, and long titles and code render', async () => {
  const previous = await list.evaluate(() => window.engram.botsList())
  await list.reload()
  await expect(list.getByTestId('list-window')).toBeVisible()
  expect((await list.evaluate(() => window.engram.botsList())).length).toBe(previous.length)
  await expect(list.getByTestId('list-section-mine').locator('.list-row')).toHaveCount(previous.length)
  await screenshot('ui-list.png', list)
  const windows = app.windows().length
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-new-bot').click()
  await expect.poll(async () => (await list.evaluate(() => window.engram.botsList())).length).toBe(previous.length + 1)
  const fresh = await shownRoom(list, (await list.evaluate(() => window.engram.botsList())).find(one => !previous.some(old => old.id === one.id))!.id)
  await expect(fresh.getByTestId('room-view')).toBeAttached()
  expect(app.windows().length).toBe(windows)
  await expect(fresh.locator('[data-testid="bot-welcome"], [data-testid="welcome-input"], .welcome-starters')).toHaveCount(0)
  await expect(fresh.locator('.bots-view .bubble-msg.assistant')).toHaveCount(1)
  await expect(fresh.locator('.bubble-turn.mine')).toHaveCount(0)
  await expect(fresh.locator('.topbar')).toHaveCount(0)
  await screenshot('ui-new-room.png', list)
  await fresh.getByTestId('bots-input').fill('Summarize our deploy procedure')
  await fresh.getByTestId('bots-input-send').click()
  await expect(fresh.locator('.bubble-turn.mine')).toHaveCount(1)
  await expect(fresh.locator('.bots-view .bubble-msg.assistant')).toHaveCount(2)
  await expect(fresh.locator('.bots-view .bubble-msg.assistant').last()).toContainText('Record this if you want it kept', { timeout: 30_000 })
  expect((await list.evaluate(() => window.engram.botsList())).length).toBe(previous.length + 1)
  const bot = await createBot(paths, { name: '팀의 주간 보고서와 제안서 작성 결과를 검토하고 수정하는 아주 긴 대화 제목' })
  await appendBotTurn(paths, bot.id, { role: 'assistant', at: new Date().toISOString(), text: '수정된 제안서의 백업은 `Engram_도입_제안.pptx.e1b9abd7fa904dd291589bfd2e0d7de6.bak`입니다.\n\n```python\nif ready:\n    run()\n```' })
  await sendEngramEvent(app, { type: 'bots:changed' })
  const title = list.getByTestId(`list-row-${bot.id}`).locator('.list-row-name')
  await expect(title).toHaveCSS('text-overflow', 'ellipsis')
  expect(await title.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
  const long = await roomWindow(app, bot.id)
  await expect(long.locator('.answer-code pre')).toContainText('    run()')
  await long.getByRole('button', { name: 'Copy code', exact: true }).click()
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('if ready:\n    run()\n')
  await long.getByRole('button', { name: 'Copy answer', exact: true }).last().click()
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain('```python\nif ready:\n    run()\n```')
  const geometry = await long.locator('.bots-chat').evaluate((node) => {
    const composer = node.querySelector('.bots-write')!.getBoundingClientRect()
    const thread = node.querySelector('.bots-thread')!
    const style = getComputedStyle(thread)
    return { composer: composer.width, content: thread.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) }
  })
  expect(Math.abs(geometry.composer - geometry.content)).toBeLessThanOrEqual(1)
  await screenshot('ui-conversation.png', long)
  await openSettings(app)
  await expect(list.getByTestId('settings-theme')).toBeVisible()
  await expect(list.getByTestId('setting-autostart')).toHaveCount(0)
  await expect(list.getByTestId('setting-computer-use')).toHaveCount(0)
  await expect(list.getByTestId('computer-use-state')).toHaveCount(0)
  await screenshot('ui-settings.png', list)
  await list.getByRole('button', { name: 'Close settings', exact: true }).click()
  await expect(list.getByTestId('settings-view')).toHaveCount(0)
  expect(await list.evaluate(() => window.engram.settingsGet())).not.toHaveProperty('computerUse')
})
test('the room composer offers no model choice and stays inside the room at every window size', async () => {
  page = await roomWindow(app, deployId)
  for (const size of [{ width: 1280, height: 840 }, { width: 948, height: 620 }, { width: 620, height: 480 }]) {
    await page.setViewportSize(size)
    await expect(page.getByTestId('model-picker')).toHaveCount(0)
    await expect.poll(() => page.locator('.bots-write').evaluate((node) => {
      const rect = node.getBoundingClientRect()
      const host = document.querySelector('.bots-main')!.getBoundingClientRect()
      return rect.left >= host.left && rect.right <= host.right && rect.top >= host.top
    })).toBe(true)
    await screenshot(`ui-room-model-${size.width}.png`)
  }
  await page.setViewportSize({ width: 1280, height: 840 })
})
test('the conversation survives closing its room window and opening it again', async () => {
  await app.evaluate(({ BrowserWindow }, url) => { BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!.close() }, page.url())
  await expect.poll(() => app.windows().some(one => one.url().endsWith(`#room/${encodeURIComponent(deployId)}`))).toBe(false)
  page = await roomWindow(app, deployId)
  const answer = page.locator('[data-testid="room-view"] .bubble-msg.assistant').last()
  await expect(answer).toContainText('Record this if you want it kept', { timeout: 15_000 })
})
test('the composer + only attaches files, and the room has no sidebar, title pill, info pane, memory panel or model picker', async () => {
  await expect(page.locator('.bots-head button')).toHaveCount(0)
  await expect(page.getByTestId('bots-memory-toggle')).toHaveCount(0)
  await expect(page.getByTestId('computer-controls-open')).toHaveCount(0)
  await expect(page.getByTestId('composer-web')).toHaveCount(0)
  await expect(page.locator('.bots-write .chat-add-menu:not(.chat-mention-menu)')).toHaveCount(0)
  await expect(page.getByTestId('bots-input-add')).toHaveAttribute('aria-label', 'Add to conversation')
  await page.getByTestId('bots-input-add').click()
  await expect(page.getByTestId('composer-menu').getByRole('menuitem')).toHaveText(['Attach files', 'Attach photos'])
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('composer-add-file').click()
  await chooser
  await expect(page.getByTestId('composer-menu')).toHaveCount(0)
  await expect(page.locator(':popover-open')).toHaveCount(0)
  for (const id of ['bots-title-pill', 'bot-info-pane', 'bots-memory', 'app-sidebar', 'topbar']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.locator('.bots-memory')).toHaveCount(0)
  expect((await page.locator('.bots-write').boundingBox())!.x).toBeGreaterThanOrEqual(0)
  await expect(page.getByTestId('model-picker')).toHaveCount(0)
  await expect(page.locator('.bots-write').getByRole('button', { name: 'Permissions' })).toHaveCount(0)
})
test('the list keeps one row per bot, and its row focuses the open room instead of opening another', async () => {
  const rows = list.getByTestId('list-section-mine').locator('.list-row')
  const count = await rows.count()
  expect(count).toBe((await list.evaluate(() => window.engram.botsList())).length)
  const windows = app.windows().length
  await list.getByTestId(`list-row-${deployId}`).locator('button').click()
  await expect(rows).toHaveCount(count)
  expect(app.windows().length).toBe(windows)
  expect(await roomWindow(app, deployId)).toBe(page)
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.assistant').last()).toContainText(
    'Record this if you want it kept',
  )
})
test('a question just sent and a draft not yet sent both survive using the list and another room', async () => {
  const composer = page.locator('.bots-write textarea')
  await expect(composer).toHaveCount(1)
  await composer.fill('Where do we deploy from?')
  await composer.press('Enter')
  await list.getByTestId('list-tab-chats').click()
  await expect(list.getByTestId('list-chats')).toBeVisible()
  await list.getByTestId('list-tab-people').click()
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last()).toContainText('Where do we deploy from?')
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.assistant').last()).toContainText(
    'Record this if you want it kept',
    { timeout: 30_000 },
  )
  await composer.fill('unsent thought')
  const other = (await list.evaluate(id => window.engram.botsList().then(bots => bots.find(bot => bot.id !== id)!.id), deployId))
  await expect((await roomWindow(app, other)).locator('.bots-write textarea')).not.toHaveValue('unsent thought')
  expect(await roomWindow(app, deployId)).toBe(page)
  await expect(page.locator('.bots-write textarea')).toHaveValue('unsent thought')
})
test('conversation keeps narration between compact activity groups and shows visited website icons', async () => {
  const bot = await createBot(paths, { name: 'Research and review' })
  await recordBotSites(paths, bot.id, ['https://example.com/research'])
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', () => ({ ok: true }))
    ipcMain.removeHandler('site:icon')
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
    const header = Buffer.alloc(22)
    header.writeUInt16LE(1, 2)
    header.writeUInt16LE(1, 4)
    header[6] = header[7] = 1
    header.writeUInt16LE(1, 10)
    header.writeUInt16LE(32, 12)
    header.writeUInt32LE(png.length, 14)
    header.writeUInt32LE(22, 18)
    ipcMain.handle('site:icon', () => `data:image/x-icon;base64,${Buffer.concat([header, png]).toString('base64')}`)
  })
  page = await roomWindow(app, bot.id)
  await page.getByTestId('bots-input').fill('Compare the options and prepare a short review.')
  await page.getByTestId('bots-input').press('Enter')
  await expect(page.getByTestId('bots-typing')).toHaveCount(1)
  const lines = ['said: I will check the source and compare the available options.', 'open_page: https://example.com/research', 'read_open_page: https://example.com/research', 'you: Keep the original document unchanged.', 'said: The source is checked. I am now preparing the review.', 'file_create_copy: review.md']
  for (const line of lines) await sendEngramEvent(app, { type: 'bot:step', channel: `bot-${bot.id}`, line })
  const work = page.getByTestId('bot-work')
  await expect(work.locator('.bot-work-lines > li')).toHaveCount(3)
  await expect(work.locator('.bot-work-lines > li').nth(0)).toContainText('I will check the source')
  await expect(work.locator('.bot-work-lines > li').nth(1)).toHaveText('Keep the original document unchanged.')
  await expect(work.locator('.bot-work-lines > li').nth(2)).toContainText('The source is checked')
  await expect(work.locator('.work-group')).toHaveCount(0)
  await expect(page.locator('.bubble-msg.assistant:not(.pending)')).toHaveCount(0)
  await expect(page.locator('.bubble-msg.assistant.pending')).toHaveCount(1)
  await sendEngramEvent(app, {
    type: 'chat:done', channel: `bot-${bot.id}`, text: '## The review is ready\n\nThe options are compared and the source is available for your review.\n\n- Check the assumptions before choosing.\n- Keep the original document unchanged.\n\nhttps://example.com/research\n\nBackup: `검토_결과.pptx.e1b9abd7fa904dd291589bfd2e0d7de6.bak`',
  })
  const done = page.getByTestId('bot-work-done')
  await expect(done.locator('.bot-work-lines > li')).toHaveText(lines.filter(line => /^(said|you): /.test(line)).map(line => line.slice(line.indexOf(': ') + 2)))
  await expect(page.getByTestId('bots-typing')).toHaveCount(0)
  await expect(page.locator('.bot-work-card, .work-group, [data-testid="bot-work-toggle"], [data-testid="bots-work-steps"]')).toHaveCount(0)
  for (const line of lines.filter(line => !/^(said|you): /.test(line))) await expect(page.getByTestId('bots-thread')).not.toContainText(line)
  await expect(page.locator('.answer-sites .answer-site')).toHaveText('example.com')
  await expect(page.locator('.answer-sites img.site-icon')).toBeVisible()
  expect(await page.locator('.answer-sites img.site-icon').evaluate(async (node: HTMLImageElement) => { await node.decode(); return node.naturalWidth })).toBe(1)
  await expect(page.locator('.bubble-msg.assistant').locator('.bubble-msg-body a')).toHaveCount(0)
  await expect(page.locator('.bubble-msg.assistant').locator('.answer-sites a')).toHaveAttribute('href', 'https://example.com/research')
  expect(await page.locator('.bubble-msg-body h2').evaluate(node => [getComputedStyle(node).fontSize, getComputedStyle(node.parentElement!).fontSize])).toEqual(['17px', '15px'])
  await expect(page.getByTestId('preview-card')).toHaveCount(0)
  await expect(page.getByTestId('work-chip')).toHaveCount(0)
  await expect(page.locator('.web-pane')).toBeHidden()
  await screenshot('ui-conversation-activity.png')
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark')
  await screenshot('ui-conversation-activity-dark.png')
  await page.evaluate(() => document.documentElement.dataset.theme = 'light')
  await page.setViewportSize({ width: 620, height: 720 })
  await expect.poll(() => page.locator('.bots-thread').evaluate(node => innerWidth === 620 && node.scrollWidth <= node.clientWidth)).toBe(true)
  await screenshot('ui-conversation-activity-compact.png')
})
test('request errors show one plain line inside the thread with send again and no details or copy in both themes', async () => {
  await expect.poll(() => list.evaluate(() => window.engram.botsList()).then(() => true, () => false)).toBe(true)
  const bot = await createBot(paths, { name: 'Request error check' })
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', () => ({ ok: true }))
  })
  page = await roomWindow(app, bot.id)
  await page.setViewportSize({ width: 900, height: 720 })
  await windowSize(app, page, 900, 720)
  await page.getByTestId('bots-input').fill('Check the report')
  await page.getByTestId('bots-input').press('Enter')
  const raw = '[codex] {"type":"error","error":{"code":"invalid_json_schema","message":"Invalid schema for response_format: Missing text."},"status":400}'
  await sendEngramEvent(app, { type: 'chat:error', channel: `bot-${bot.id}`, message: raw })
  const error = page.getByTestId('bubble-failed')
  const line = 'Something went wrong and this one did not finish. Say it once more and I will try again.'
  const plain = async (again: string[]) => {
    await expect(error.locator('p')).toHaveText(line)
    await expect(error).not.toContainText(/invalid_json_schema|response_format|codex|400/)
    await expect(error.locator('pre, details, summary')).toHaveCount(0)
    await expect(error.getByRole('button')).toHaveText(again)
    await expect(page.locator('.bubble-msg.assistant')).toHaveCount(0)
    await expect(page.getByTestId('answer-outage-retry')).toHaveCount(0)
  }
  await plain(['Send again'])
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
    expect(await error.evaluate(node => {
      const probe = document.createElement('i')
      probe.style.color = 'var(--danger-text)'
      node.append(probe)
      const danger = getComputedStyle(probe).color
      probe.remove()
      const box = node.getBoundingClientRect(), thread = node.closest('.bots-thread')!.getBoundingClientRect()
      return { danger: getComputedStyle(node.querySelector('p')!).color === danger, fits: node.scrollWidth <= node.clientWidth && box.left >= thread.left && box.right <= thread.right }
    })).toEqual({ danger: true, fits: true })
    await screenshot(`ui-request-error-${theme}.png`)
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: raw, at: new Date().toISOString() })
  await page.reload()
  await expect(page.getByTestId('room-view')).toBeAttached()
  await plain([])
})
test('"@" lists teammates and never apps: the words stay as typed and are sent as written', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('apps:list')
    ipcMain.handle('apps:list', () => [
      { app: 'outlook', label: 'Outlook', hours: 3, days: 5, on: true, icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' },
      { app: 'onenote', label: 'OneNote', hours: 1, days: 2, on: false },
      { app: 'excel', label: 'Excel', hours: 2, days: 4, on: true },
    ])
  })
  await expect.poll(() => list.evaluate(() => window.engram.botsList()).then(() => true, () => false), { timeout: 60_000 }).toBe(true)
  const bot = await createBot(paths, { name: 'Mention check' })
  page = await roomWindow(app, bot.id)
  await page.setViewportSize({ width: 1280, height: 800 })
  await windowSize(app, page, 1280, 800)
  const composer = page.getByTestId('bots-input')
  const menu = page.getByTestId('bots-input-mentions'), named = page.getByTestId('bots-input-named')
  const options = page.getByTestId('mention-option')
  const bots = await list.evaluate(() => window.engram.botsList().then(all => all.map(one => one.name)))
  const none = async () => {
    await expect(menu).toHaveCount(0)
    await expect(named).toHaveCount(0)
    for (const name of await options.allTextContents()) expect(bots).toContain(name)
    await expect(page.locator('.bots-write').getByRole('option', { name: /Outlook|OneNote|Excel/ })).toHaveCount(0)
    await expect(page.locator('.chat-mention-menu, .chat-mention-chip, .chat-add-menu')).toHaveCount(0)
  }
  await composer.fill('')
  await composer.pressSequentially('sort it @o')
  await expect(options.first()).toBeVisible()
  await none()
  await composer.press('ArrowDown')
  await expect(composer).toHaveValue('sort it @o')
  await composer.pressSequentially('utlook and @')
  await expect(options.first()).toBeVisible()
  await none()
  await expect(composer).toHaveValue('sort it @outlook and @')
  await composer.press('Escape')
  await expect(page.getByTestId('mention-list')).toHaveCount(0)
  await composer.press('Enter')
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last()).toHaveText('sort it @outlook and @')
  await expect(composer).toHaveValue('')
  await none()
})
