import { expect, test, _electron as electron } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2 } from 'core'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, near, sendEngramEvent, settleAnimations, steadily, windowSize } from './navigation.js'
import { roomWindow } from './room-window.mjs'

test('Office activity events show a localized card without an image', async () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = await initVault(await mkdtemp(join(tmp, 'office-preview-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Office preview' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '메일 확인해 줘', at: new Date().toISOString() })
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'office-preview-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
  } })
  try {
    const page = await roomWindow(app, bot.id)
    await windowSize(app, page, 1440, 900)
    const lane = `bot-${bot.id}`
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
    await sendEngramEvent(app, { type: 'desktop:preview', frames: [{ id: `office:${lane}`, lane, title: 'Outlook', activity: 'Checking your mail', captureState: 'activity', current: true, at: Date.now() }] })
    await expect(page.getByTestId('work-panel')).toHaveAttribute('data-mode', 'docked')
    await expect(page.getByTestId('work-chip')).toHaveCount(0)
    const card = page.getByTestId('work-panel').getByTestId('preview-card')
    await expect(card.locator('.preview-card-caption')).toHaveText('Outlook · 메일 확인')
    await expect(card.locator('.preview-card-state')).toHaveText('창 없이 Office에서 읽는 중')
    await expect(card.locator('img, canvas')).toHaveCount(0)
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: false })
    await sendEngramEvent(app, { type: 'chat:done', channel: lane })
    await expect(card).toHaveCount(0, { timeout: 2000 })
    await page.waitForTimeout(5000)
    await expect(card).toHaveCount(0)
  } finally { await closeTestApp(app) }
})

test('Office activity card can be closed without hover so it stops covering the thread', async () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = await initVault(await mkdtemp(join(tmp, 'office-preview-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Office overlap' })
  for (let turn = 0; turn < 14; turn++) {
    await appendBotTurn(paths, bot.id, { role: 'user', text: `질문 ${turn}`, at: new Date().toISOString() })
    await appendBotTurn(paths, bot.id, { role: 'assistant', text: `답변 ${turn}\n\n${'긴 설명 문장입니다. '.repeat(12)}`, at: new Date().toISOString() })
  }
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'office-preview-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
  } })
  try {
    const page = await roomWindow(app, bot.id)
    await windowSize(app, page, 800, 700)
    const lane = `bot-${bot.id}`
    const thread = page.getByTestId('bots-thread')
    await expect(thread.locator('.bubble-msg')).not.toHaveCount(0)
    expect(await thread.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
    await sendEngramEvent(app, { type: 'desktop:preview', frames: [{ id: `office:${lane}`, lane, title: 'Outlook', activity: 'Checking your mail', captureState: 'activity', current: true, at: Date.now() }] })
    const card = page.getByTestId('preview-card')
    const pill = page.getByTestId('work-chip')
    await pill.click()
    await expect(page.getByTestId('work-panel')).toHaveAttribute('data-mode', 'sheet')
    await expect(card.locator('.preview-card-state')).toHaveText('창 없이 Office에서 읽는 중')
    await page.mouse.move(1, 1)
    const collapse = page.getByTestId('work-panel').getByRole('button', { name: '닫기' })
    await expect.poll(() => collapse.evaluate(node => Number(getComputedStyle(node).opacity))).toBeGreaterThan(0)
    await collapse.click()
    await expect(pill).toBeVisible()
    await expect(card).toHaveCount(0)
    const overlaps = () => page.evaluate(() => {
      const box = document.querySelector('[data-testid="work-chip"]')!.getBoundingClientRect()
      const view = document.querySelector('[data-testid="bots-thread"]')!.getBoundingClientRect()
      return [...document.querySelectorAll('[data-testid="bots-thread"] .bubble-msg')].map(node => node.getBoundingClientRect())
        .filter(rect => rect.bottom > view.top && rect.top < view.bottom)
        .some(rect => rect.left < box.right && rect.right > box.left && Math.max(rect.top, view.top) < box.bottom && rect.bottom > box.top)
    })
    await thread.evaluate(node => { node.scrollTop = 0 })
    expect(await overlaps()).toBe(false)
    await thread.evaluate(node => { node.scrollTop = node.scrollHeight })
    expect(await overlaps()).toBe(false)
    await pill.click()
    await expect(card).toBeVisible()
    await expect(card.locator('.preview-card-caption')).toHaveText('Outlook · 메일 확인')
  } finally { await closeTestApp(app) }
})

test('Office activity cards for different apps keep their own look when the current app changes', async () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = await initVault(await mkdtemp(join(tmp, 'office-preview-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Office mix' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '메일이랑 엑셀 확인해 줘', at: new Date().toISOString() })
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'office-preview-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
  } })
  try {
    const page = await roomWindow(app, bot.id)
    await windowSize(app, page, 1440, 900)
    const lane = `bot-${bot.id}`
    const now = Date.now()
    const frames = (outlookCurrent: boolean) => [
      { id: `office:${lane}:Excel`, lane, title: 'Excel', activity: 'Working with documents', captureState: 'activity', current: !outlookCurrent, at: now + 1 },
      { id: `office:${lane}:Outlook`, lane, title: 'Outlook', activity: outlookCurrent ? 'Checking your calendar' : 'Checking your mail', captureState: 'activity', current: outlookCurrent, at: outlookCurrent ? now + 2 : now },
    ]
    const send = async (events: Record<string, unknown>[]) => { for (const event of events) await sendEngramEvent(app, event) }
    await send([{ type: 'bot:working', channel: lane, working: true }, { type: 'desktop:preview', frames: frames(false) }])
    const panel = page.getByTestId('work-panel')
    const front = panel.getByTestId('preview-card')
    const tab = (title: string) => panel.locator(`.work-tab[data-frame="office:${lane}:${title}"]`)
    await expect(front.locator('.preview-card-caption')).toHaveText('Excel · 문서 작업')
    await expect(front.locator('.preview-card-state svg.lucide-file-spreadsheet')).toHaveCount(1)
    await expect(tab('Outlook')).toHaveText('Outlook')
    await expect(tab('Outlook')).toHaveAttribute('aria-selected', 'false')
    await tab('Excel').click()
    await send([{ type: 'desktop:preview', frames: frames(true) }])
    await expect(tab('Outlook')).toHaveText('Outlook')
    await expect(tab('Outlook')).toHaveAttribute('aria-selected', 'false')
    await expect(front.locator('.preview-card-state svg.lucide-file-spreadsheet')).toHaveCount(1)
    await expect(front.locator('.preview-card-caption')).toHaveText(/^Excel/)
    await expect(front.locator('.preview-card-caption')).not.toContainText('Outlook')
    await tab('Outlook').press('Enter')
    await expect(front.locator('.preview-card-caption')).toHaveText('Outlook · 일정 확인')
    await expect(front.locator('.preview-card-state svg.lucide-calendar')).toHaveCount(1)
    await expect(tab('Excel')).toHaveText('Excel')
    await expect(tab('Excel')).toHaveAttribute('aria-selected', 'false')
  } finally { await closeTestApp(app) }
})

for (const length of ['long', 'short'] as const) test(`Office activity card arriving and leaving leaves a ${length} thread exactly where it was`, async () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = await initVault(await mkdtemp(join(tmp, 'office-preview-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: `Office ${length} shift` })
  for (let turn = 0; turn < (length === 'long' ? 14 : 1); turn++) {
    await appendBotTurn(paths, bot.id, { role: 'user', text: `질문 ${turn}`, at: new Date().toISOString() })
    await appendBotTurn(paths, bot.id, { role: 'assistant', text: `답변 ${turn}\n\n${'긴 설명 문장입니다. '.repeat(length === 'long' ? 12 : 1)}`, at: new Date().toISOString() })
  }
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'office-preview-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
  } })
  try {
    const page = await roomWindow(app, bot.id)
    await windowSize(app, page, 1440, 900)
    const lane = `bot-${bot.id}`
    const thread = page.getByTestId('bots-thread')
    await expect(thread.locator('.bubble-msg')).toHaveCount(length === 'long' ? 28 : 2)
    await settleAnimations(page)
    if (length === 'long') await thread.evaluate(node => { node.scrollTop = Math.round((node.scrollHeight - node.clientHeight) / 2) })
    await steadily(page, () => thread.evaluate(node => [node.scrollTop, node.scrollHeight]))
    const scroll = await thread.evaluate((node) => {
      const view = node.getBoundingClientRect()
      const bubble = [...node.querySelectorAll<HTMLElement>('.bubble-msg')].find(one => { const box = one.getBoundingClientRect(); return box.top >= view.top && box.bottom <= view.bottom })!
      bubble.dataset.probe = ''
      return { top: node.scrollTop, overflows: node.scrollHeight > node.clientHeight }
    })
    if (length === 'long') expect(scroll.top).toBeGreaterThan(0)
    else expect(scroll).toEqual({ top: 0, overflows: false })
    const probe = thread.locator('[data-probe]')
    const geometry = () => page.evaluate(() => {
      const thread = document.querySelector<HTMLElement>('[data-testid="bots-thread"]')!
      const box = thread.getBoundingClientRect()
      return [document.querySelector('[data-probe]')!.getBoundingClientRect().top, box.top, box.height, thread.scrollTop, document.querySelector('.bots-chat > .bots-write')!.getBoundingClientRect().top]
    })
    const before = await steadily(page, geometry)
    const card = page.getByTestId('preview-card')
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
    await sendEngramEvent(app, { type: 'desktop:preview', frames: [{ id: `office:${lane}`, lane, title: 'Outlook', activity: 'Checking your mail', captureState: 'activity', current: true, at: Date.now() }] })
    await expect(card.locator('.preview-card-state')).toHaveText('창 없이 Office에서 읽는 중')
    await settleAnimations(page)
    expect(near(await geometry(), before), `mounted ${await geometry()} vs ${before}`).toBe(true)
    const covers = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="preview-card"]')!.getBoundingClientRect()
      const view = document.querySelector('[data-testid="bots-thread"]')!.getBoundingClientRect()
      return [...document.querySelectorAll('[data-testid="bots-thread"] .bubble-msg')].map(node => node.getBoundingClientRect())
        .filter(box => box.bottom > view.top && box.top < view.bottom)
        .map(box => Math.max(0, Math.min(box.right, card.right) - Math.max(box.left, card.left)) * Math.max(0, Math.min(box.bottom, card.bottom) - Math.max(box.top, card.top)))
    })
    expect(Math.max(0, ...covers)).toBeLessThanOrEqual(1)
    await expect(probe).toBeInViewport()
    await sendEngramEvent(app, { type: 'desktop:preview', frames: [] })
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: false })
    await expect(card).toHaveCount(0)
    await settleAnimations(page)
    expect(near(await geometry(), before), `removed ${await geometry()} vs ${before}`).toBe(true)
    await expect(probe).toBeInViewport()
  } finally { await closeTestApp(app) }
})

test('a reader in the middle of a long thread keeps the row they read when a turn above changes height, and a jump to a quoted message still arrives', async () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = await initVault(await mkdtemp(join(tmp, 'office-preview-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Reader hold' })
  for (let turn = 0; turn < 20; turn++) {
    await appendBotTurn(paths, bot.id, { id: `asked-${turn}`, role: 'user', text: `질문 ${turn}`, at: new Date().toISOString() })
    await appendBotTurn(paths, bot.id, { role: 'assistant', text: `답변 ${turn}\n\n${'긴 설명 문장입니다. '.repeat(40)}`, at: new Date().toISOString() })
  }
  await appendBotTurn(paths, bot.id, { role: 'user', text: '이거 다시 알려줘', re: 'asked-6', at: new Date().toISOString() })
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'office-preview-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
  } })
  try {
    const page = await roomWindow(app, bot.id)
    await windowSize(app, page, 1440, 900)
    const thread = page.getByTestId('bots-thread')
    await expect(thread.locator('.bubble-msg')).toHaveCount(41)
    const quoted = thread.locator('[data-msg="asked-6"]')
    await quoted.evaluate(node => { node.scrollIntoView({ block: 'center' }) })
    const probe = () => quoted.evaluate(node => [node.getBoundingClientRect().top])
    const grow = (height: string) => thread.locator('.bubble-turn').first().evaluate((node, height) => { (node as HTMLElement).style.minHeight = height }, height)
    const before = await steadily(page, probe)
    for (const height of ['700px', '300px', '900px', '']) {
      await grow(height)
      const now = await steadily(page, probe)
      expect(near(now, before), `a turn above at ${height || 'its own height'}: ${now} vs ${before}`).toBe(true)
    }
    await page.getByTestId('room-jump').click()
    await expect.poll(() => thread.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(1)
    await steadily(page, () => thread.evaluate(node => [node.scrollTop, node.scrollHeight]))
    await expect(page.getByTestId('room-jump')).toHaveCount(0)
    await expect(quoted).not.toBeInViewport()
    await thread.evaluate(node => new Promise<void>((done) => {
      const left = () => {
        if (node.scrollHeight - node.clientHeight - node.scrollTop < 100) return
        node.removeEventListener('scroll', left)
        done()
      }
      node.addEventListener('scroll', left)
      node.querySelector<HTMLElement>('[data-testid="bubble-quote"]')!.click()
    }))
    await grow('200px')
    await expect(quoted).toBeInViewport()
    await steadily(page, () => thread.evaluate(node => [node.scrollTop]))
    await expect(quoted).toBeInViewport()
  } finally { await closeTestApp(app) }
})
