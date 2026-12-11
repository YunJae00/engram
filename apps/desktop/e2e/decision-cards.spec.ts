import { test, expect, _electron as electron } from '@playwright/test'
import { initVault, resetBotsToV2, createBot, appendBotTurn, createTask, updateTask, listTasks } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { sendEngramEvent, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

test('the chat shows localized approval and choice cards without overflow', async () => {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = await initVault(await mkdtemp(join(root, 'decision-cards-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Approval fixture' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '내용 확인해줘', at: new Date().toISOString() })
  const task = await createTask(paths, 'Review content', bot.id)
  await updateTask(paths, task.id, value => {
    value.state = 'waiting'
    value.approvals.push({ id: 'split-approval', words: 'Submit review', url: 'https://example.test/review', host: 'example.test', at: new Date().toISOString() })
  })
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(root, 'decision-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1' },
  })
  try {
    const list = await listWindow(app, 60_000)
    await expect.poll(() => list.evaluate(() => window.engram.vaultReady()), { timeout: 60_000 }).toBe(true)
    const page = await roomWindow(app, bot.id)
    await page.setViewportSize({ width: 950, height: 900 })
    await expect(page.getByTestId('mission-layout-2')).toHaveCount(0)
    const tile = page.getByTestId('room-view')
    const approval = tile.getByTestId('task-approvals')
    await expect(approval).toContainText('진행하기 전에')
    await expect(approval.getByRole('button', { name: '진행해 주세요' })).toBeVisible()
    const shown = `${'echo safe; '.repeat(30)}Remove-Item report.txt`
    const command = `Run this command outside the sandbox?\n${shown}`
    await updateTask(paths, task.id, value => {
      value.state = 'running'
      value.approvals[0]!.words = command
      value.approvals[0]!.url = 'file:///work#command-one'
    })
    await app.evaluate(({ ipcMain }, tasks) => {
      ipcMain.removeHandler('tasks:list')
      ipcMain.handle('tasks:list', () => tasks)
    }, await listTasks(paths))
    await sendEngramEvent(app, { type: 'tasks:changed' })
    await expect(approval.locator('.approval-command')).toHaveText(shown)
    await expect(approval.locator('.decision-card-title')).toHaveText('제 작업 폴더 밖에서 해야 하는 일이에요. 실행해도 될까요?')
    await expect(approval.getByText('진행하기 전에')).toHaveCount(1)
    await expect(approval.getByRole('button', { name: '진행해 주세요' })).toBeEnabled()
    expect(await approval.evaluate(node => !!node.closest('.bots-thread'))).toBe(true)
    await sendEngramEvent(app, { type: 'chat:offer', channel: `bot-${bot.id}`, offer: { kind: 'asked', question: 'Which one?', options: ['먼저 확인해줘', '나중에 할게'] } })
    await expect(tile.getByTestId('bots-choices')).toHaveCount(0)
    await expect(tile.getByRole('button', { name: /먼저 확인해줘|나중에 할게/ })).toHaveCount(0)
    for (const width of [950, 620]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(approval.getByRole('button', { name: '진행해 주세요' })).toBeVisible()
      expect(await approval.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
      await approval.getByRole('button', { name: '진행해 주세요' }).scrollIntoViewIfNeeded()
      expect(await approval.getByRole('button', { name: '진행해 주세요' }).evaluate(node => {
        const box = node.getBoundingClientRect()
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })).toBe(true)
    }
    await writeFile(join(root, 'release-066-split-cards.png'), await windowPng(app, page))
  } finally { await app.close() }
})

test('an answered approval card leaves with its motion and cannot be pressed twice on the way out', async () => {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = await initVault(await mkdtemp(join(root, 'decision-leave-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: '정원' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '꽃집에 화분 주문 넣어줘', at: new Date().toISOString() })
  const task = await createTask(paths, '화분 주문', bot.id)
  await updateTask(paths, task.id, value => {
    value.state = 'waiting'
    value.approvals.push({ id: 'pot-order', words: '주문 넣기', url: 'https://example.test/order', host: 'example.test', at: new Date().toISOString() })
  })
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(root, 'decision-leave-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1' },
  })
  try {
    const list = await listWindow(app, 60_000)
    await expect.poll(() => list.evaluate(() => window.engram.vaultReady()), { timeout: 60_000 }).toBe(true)
    const page = await roomWindow(app, bot.id)
    const card = page.getByTestId('task-approval-pot-order')
    await expect(card).toBeVisible()
    await page.evaluate(() => {
      const watched = globalThis as typeof globalThis & { cardGone: (string | null)[] }
      watched.cardGone = []
      new MutationObserver(records => { for (const record of records) for (const node of record.removedNodes) if (node instanceof HTMLElement) for (const one of [node, ...node.querySelectorAll<HTMLElement>('[data-testid="task-approval-pot-order"]')]) if (one.dataset['testid'] === 'task-approval-pot-order') watched.cardGone.push(one.dataset['motion'] ?? null) }).observe(document.body, { childList: true, subtree: true })
    })
    await card.getByRole('button', { name: '안 할게요' }).click()
    await expect.poll(async () => (await listTasks(paths)).find(one => one.id === task.id)?.approvals[0]?.answer).toBe('decline')
    await expect(card).toHaveAttribute('data-motion', 'leave')
    expect(await card.evaluate(node => getComputedStyle(node).pointerEvents)).toBe('none')
    expect(await card.evaluate(node => node.getAnimations().map(one => (one as CSSAnimation).animationName))).toEqual(['exit-up'])
    await page.evaluate(() => { for (const animation of document.getAnimations()) if (animation.effect?.getTiming().iterations !== Infinity) animation.finish() })
    await expect(card).toHaveCount(0)
    expect(await page.evaluate(() => (globalThis as typeof globalThis & { cardGone: (string | null)[] }).cardGone)).toEqual(['leave'])
  } finally { await app.close() }
})

test('an ask with options arrives with motion, stays above the composer, and the list says it is waiting until the choice is sent', async () => {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = await initVault(await mkdtemp(join(root, 'decision-choice-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Choice fixture' })
  for (let n = 0; n < 24; n++) await appendBotTurn(paths, bot.id, { role: n % 2 ? 'assistant' : 'user', text: `앞서 나눈 이야기 ${n}번째 줄입니다. 스크롤이 생기도록 충분히 길게 적습니다.`, at: new Date(Date.now() - (40 - n) * 1000).toISOString() })
  const userData = await mkdtemp(join(root, 'decision-choice-user-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'ko' }))
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1' },
  })
  try {
    const list = await listWindow(app, 60_000)
    await expect.poll(() => list.evaluate(() => window.engram.vaultReady()), { timeout: 60_000 }).toBe(true)
    await app.evaluate(({ ipcMain }) => {
      const fixture = globalThis as typeof globalThis & { pending: { resolve(): void }[]; requests: string[] }
      fixture.pending = []; fixture.requests = []
      ipcMain.removeHandler('chat:send')
      ipcMain.handle('chat:send', (_event, request: { message: string }) => {
        fixture.requests.push(request.message)
        return new Promise<void>(resolve => { fixture.pending.push({ resolve }) })
      })
    })
    const page = await roomWindow(app, bot.id)
    await page.setViewportSize({ width: 950, height: 720 })
    const requests = () => app.evaluate(() => (globalThis as typeof globalThis & { requests: string[] }).requests)
    const resolveAll = () => app.evaluate(() => { const fixture = globalThis as typeof globalThis & { pending: { resolve(): void }[] }; for (const one of fixture.pending.splice(0)) one.resolve() })
    const input = page.getByTestId('bots-input')
    await input.fill('보내줘')
    await input.press('Enter')
    await expect.poll(requests).toEqual(['보내줘'])
    const asked = '언제 받으실래요? 오전에는 회의가 길게 잡혀 있어서 바로 열어 보기 어렵고, 오후에는 바깥 일정이 있어서 이동하면서 보시게 될 수도 있어요.'
    const at = new Date().toISOString()
    await appendBotTurn(paths, bot.id, { role: 'user', text: '보내줘', at })
    await appendBotTurn(paths, bot.id, { role: 'assistant', text: asked, options: ['오전', '오후'], at })
    await sendEngramEvent(app, { type: 'chat:done', channel: `bot-${bot.id}`, text: asked, options: ['오전', '오후'] })
    await resolveAll()
    const card = page.getByTestId('decision-choice')
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute('data-motion', 'enter')
    await expect.poll(() => card.evaluate(node => getComputedStyle(node).animationName)).toContain('enter-up')
    await expect(card.getByRole('button')).toHaveCount(2)
    await expect(input).toHaveAttribute('placeholder', '고르거나 직접 적어도 돼요')
    const thread = page.locator('.bots-thread')
    expect(await thread.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
    await thread.evaluate(node => { node.scrollTop = 0 })
    await expect.poll(() => thread.evaluate(node => node.scrollTop)).toBe(0)
    const cardBox = (await card.boundingBox())!
    const inputBox = (await input.boundingBox())!
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(inputBox.y + 1)
    expect(cardBox.y).toBeGreaterThan(0)
    const title = card.locator('.decision-card-title')
    await expect(title).toHaveText(asked)
    expect(await title.evaluate(node => node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    const jump = page.getByTestId('room-jump')
    await expect(jump).toBeVisible()
    await page.evaluate(() => { for (const animation of document.getAnimations()) if (animation.effect?.getTiming().iterations !== Infinity) animation.finish() })
    const jumpBox = (await jump.boundingBox())!
    expect(jumpBox.y + jumpBox.height).toBeLessThanOrEqual(cardBox.y + 1)
    expect(await page.evaluate(y => !document.elementFromPoint(window.innerWidth / 2, y)?.closest('.bubble-msg'), cardBox.y + cardBox.height + 8)).toBe(true)
    await expect(list.getByTestId(`list-row-${bot.id}`).locator('.list-row-line')).toHaveText('답을 기다려요')
    await page.evaluate(() => {
      const watched = globalThis as typeof globalThis & { cardGone: (string | null)[] }
      watched.cardGone = []
      new MutationObserver(records => { for (const record of records) for (const node of record.removedNodes) if (node instanceof HTMLElement && node.dataset['testid'] === 'decision-choice') watched.cardGone.push(node.dataset['motion'] ?? null) }).observe(document.body, { childList: true, subtree: true })
    })
    await card.getByRole('button', { name: '오후', exact: true }).click()
    await expect(page.locator('.bubble-msg.user', { hasText: /^오후$/ })).toHaveCount(1)
    await expect.poll(requests).toEqual(['보내줘', '오후'])
    await appendBotTurn(paths, bot.id, { role: 'user', text: '오후', at: new Date().toISOString() })
    await sendEngramEvent(app, { type: 'chat:done', channel: `bot-${bot.id}`, text: '오후에 보낼게요.' })
    await resolveAll()
    await page.evaluate(() => { for (const animation of document.getAnimations()) if (animation.effect?.getTiming().iterations !== Infinity) animation.finish() })
    await expect(card).toHaveCount(0)
    expect(await page.evaluate(() => (globalThis as typeof globalThis & { cardGone: (string | null)[] }).cardGone)).toEqual(['leave'])
    await expect(page.locator('.bubble-msg.user', { hasText: /^오후$/ })).toHaveCount(1)
    await expect(list.getByTestId(`list-row-${bot.id}`).locator('.list-row-line')).toHaveText('나: 오후')
  } finally { await app.close() }
})
