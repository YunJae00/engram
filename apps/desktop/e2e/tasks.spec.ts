import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, createTask, updateTask, initVault, listTasks, localDay, loadBots, addBotTask, readNotices, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seedBot, seededRoom, sendEngramEvent, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const MOCK_DIR = fileURLToPath(new URL('../../../fixtures/mock-responses', import.meta.url))

let app: ElectronApplication
let page: Page
let list: Page
let paths: VaultPaths

test.beforeAll(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  paths = await initVault(await mkdtemp(join(REPO_TMP, 'e2e-tasks-')), { git: false })
  app = await electron.launch({
    args: [MAIN_ENTRY, '--no-sandbox'],
    env: {
      ...process.env,
      ENGRAM_VAULT: paths.root,
      ENGRAM_USERDATA: await mkdtemp(join(REPO_TMP, 'e2e-tasks-userdata-')),
      ENGRAM_NO_GIT: '1',
      ENGRAM_NO_AUTOTIDY: '1',
      ENGRAM_ENGINE: 'mock',
      ENGRAM_TEST_FAST_SCHEDULE: '1',
      ENGRAM_MOCK_DIR: MOCK_DIR,
      ENGRAM_HIDDEN: '1',
    },
  })
  list = await listWindow(app)
  list.on('pageerror', (err) => console.error('[renderer pageerror]', err))
  await list.getByTestId('list-window').waitFor({ timeout: 60_000 })
  await expect.poll(() => list.evaluate(() => window.engram?.vaultReady() ?? false), { timeout: 60_000 }).toBe(true)
})

test.afterAll(async () => {
  await app?.close()
})

test.beforeEach(async () => {
  await expect.poll(() => list.evaluate(() => window.engram.chatActive()), { timeout: 30_000 }).toEqual([])
})

test('a quiet conversation stays in the list', async () => {
  const quiet = await seedBot(app, 'Last week expenses')
  const at = new Date(Date.now() - 3 * 86_400_000).toISOString()
  await appendBotTurn(paths, quiet.id, { role: 'user', text: 'Total last week', at })
  await appendBotTurn(paths, quiet.id, { role: 'assistant', text: '420.00 EUR', at })
  await sendEngramEvent(app, { type: 'bots:changed' })
  await expect(list.getByTestId('list-section-mine').getByTestId(`list-row-${quiet.id}`)).toBeVisible()
  await expect(list.getByTestId(`list-row-${quiet.id}`).locator('.list-row-line')).toHaveText('420.00 EUR')
  await expect(list.getByTestId('sidebar-earlier')).toHaveCount(0)
})

test('a new conversation runs as a task to the end', async () => {
  page = await seededRoom(app, 'Deploy summary')
  await page.getByTestId('room-view').getByTestId('bots-input').fill('Summarize the deploy procedure for the team')
  await page.getByTestId('room-view').getByTestId('bots-input-send').click()
  await expect(page.locator('.bots-view .bubble-msg.assistant').last()).toContainText('Record this if you want it kept', { timeout: 30_000 })
  await expect.poll(async () => (await listTasks(paths)).map((task) => [task.goal, task.state]), { timeout: 30_000 }).toEqual([['Summarize the deploy procedure for the team', 'done']])
})

test('an answer does not unlock the composer while its task is still finishing', async () => {
  const task = (await listTasks(paths))[0]!
  const channel = `bot-${task.botId}`
  await sendEngramEvent(app, { type: 'bot:working', channel, working: true })
  await sendEngramEvent(app, { type: 'chat:done', channel, text: 'Initial answer' })
  await expect(page.locator('.bots-view .bubble-stop')).toBeVisible()
  await expect(page.getByTestId('room-head')).not.toContainText('Working')
  await expect(page.getByTestId('bots-typing')).toHaveCount(1)
  await sendEngramEvent(app, { type: 'bot:step', channel, line: 'read_open_page: ' })
  await sendEngramEvent(app, { type: 'bot:observed', channel })
  await expect(page.locator('.bots-view .bubble-stop')).toBeVisible()
  await expect(page.getByTestId('bots-typing')).toHaveCount(1)
  await expect(page.locator('.bots-view .bubble-msg.assistant').filter({ hasText: 'Reading the page' })).toHaveCount(0)
  await sendEngramEvent(app, { type: 'bot:working', channel, working: false })
  await expect(page.locator('.bots-view .bubble-stop')).toHaveCount(0)
  await expect(page.getByTestId('bots-typing')).toHaveCount(0)
  await expect(page.getByTestId('room-status')).toHaveCount(0)
  await expect(page.getByTestId('room-head')).toHaveText(/\S/)
})

test('deferred decisions stay in the conversation and remain readable in narrow and dark layouts', async () => {
  const bot = await createBot(paths, { name: 'Invoice approvals' })
  const task = await createTask(paths, 'Review duplicate invoices', bot.id)
  await updateTask(paths, task.id, t => {
    t.state = 'waiting'
    t.approvals.push({ id: 'fixture-approval', words: 'Submit invoice review', url: 'https://example.test/invoices/42', host: 'example.test', at: new Date().toISOString() })
  })
  await sendEngramEvent(app, { type: 'bots:changed' })
  await sendEngramEvent(app, { type: 'tasks:changed' })
  page = await roomWindow(app, bot.id)
  const card = page.getByTestId('task-approvals')
  await expect(card).toContainText('Submit invoice review')
  const hint = card.getByTestId('task-approval-fixture-approval').locator('.decision-card-hint')
  await expect(hint).toBeVisible()
  await expect(hint).toHaveText(/confirm on the current page/)
  for (const [width, scheme] of [[1280, 'light'], [600, 'dark']] as const) {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await expect(card.getByRole('button', { name: 'Go ahead' })).toBeVisible()
    await writeFile(join(REPO_TMP, `task-approvals-${width}-${scheme}.png`), await windowPng(app, page))
  }
  await card.getByRole('button', { name: 'Decline', exact: true }).click()
  await expect.poll(async () => (await listTasks(paths)).find(t => t.id === task.id)?.approvals[0]?.answer).toBe('decline')
})

test('a question draws no choice buttons, is answered by typing, and completion notices do not expose task contents', async () => {
  const bot = await seedBot(app, 'Question fixture')
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: 'Which approach?', at: new Date().toISOString() })
  const task = await createTask(paths, 'Choose an approach', bot.id)
  await updateTask(paths, task.id, value => { value.state = 'waiting'; value.question = 'Which approach?' })
  page = await roomWindow(app, bot.id)
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.getByTestId('bots-input')).toBeVisible()
  await sendEngramEvent(app, { type: 'chat:offer', channel: `bot-${bot.id}`, offer: { kind: 'asked', question: 'Which approach?', options: ['Keep the existing workflow and prepare a read-only preview first', 'Allow editing after reviewing the preview'] } })
  await sendEngramEvent(app, { type: 'task:notice', message: 'Task done' })
  await expect(list.locator('.toast')).toHaveText('Task done')
  await expect(list.locator('.toast')).toHaveCSS('pointer-events', 'none')
  const card = page.getByTestId('bots-choices')
  await expect(card).toHaveCount(0)
  await expect(page.getByTestId('bots-thread').getByRole('button', { name: /Keep the existing workflow|Allow editing/ })).toHaveCount(0)
  await expect(page.locator('.bots-view .chat-approval')).toHaveCount(0)
  const question = page.locator('.bots-view .bubble-msg.assistant').last()
  await expect(question).toContainText('Which approach?')
  for (const [width, scheme] of [[1280, 'light'], [600, 'dark']] as const) {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await expect(question).toBeVisible()
    await expect(page.locator('.bots-chat')).toHaveCSS('animation-name', 'none')
    expect(await question.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await page.evaluate(() => { for (const animation of document.getAnimations()) if (animation.effect?.getTiming().iterations !== Infinity) animation.finish() })
    await writeFile(join(REPO_TMP, `bot-question-${width}-${scheme}.png`), await windowPng(app, page))
  }
  await page.getByTestId('bots-input').fill('Keep the existing workflow')
  await page.getByTestId('bots-input').press('Enter')
  await expect(card).toHaveCount(0)
  await expect(page.locator('.bots-view .bubble-msg.user').last()).toContainText('Keep the existing workflow')
})

test('saved multiline questions render real paragraphs once and retain literal code escapes', async () => {
  const bot = await createBot(paths, { name: 'Time report draft' })
  const question = String.raw`Today has no recorded hours.\n\n1) Draft the items\n2) Enter actual hours\n\nWhich option?` + '\n\n```js\n' + String.raw`const marker = '\n\n'` + '\n```'
  await appendBotTurn(paths, bot.id, { role: 'user', text: 'Draft today’s time report', at: new Date().toISOString() })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: question, at: new Date().toISOString() })
  const task = await createTask(paths, 'Draft a time report', bot.id)
  await updateTask(paths, task.id, value => { value.state = 'waiting'; value.question = question; value.result = question })
  page = await roomWindow(app, bot.id)
  await page.setViewportSize({ width: 1280, height: 900 })
  const answer = page.getByTestId('bots-thread').locator('.bubble-msg.assistant')
  await expect(answer.locator('ol li')).toHaveText(['Draft the items', 'Enter actual hours'])
  await expect(answer.locator('pre code')).toHaveText(String.raw`const marker = '\n\n'`)
  await expect(page.getByText('Your answer is needed', { exact: true })).toHaveCount(0)
  const text = await answer.locator('.bubble-msg-body > p').allTextContents()
  expect(text.join(' ')).not.toContain(String.raw`\n`)
  await windowPng(app, page, join(REPO_TMP, 'question-newlines.png'))
  expect(await page.evaluate(id => window.engram.botTranscript(id), bot.id)).toContainEqual(expect.objectContaining({ role: 'assistant', text: question }))
  await updateTask(paths, task.id, value => { value.question = String.raw`Choose the next step.\n\n1) Keep the draft\n2) Add hours\n\n<img src=x onerror=alert(1)>` })
  await sendEngramEvent(app, { type: 'tasks:changed' })
  const card = page.locator('.chat-approval')
  await expect(card.locator('ol li')).toHaveText(['Keep the draft', 'Add hours'])
  await expect(card).not.toContainText(String.raw`\n`)
  await expect(card.locator('img')).toHaveCount(0)
  await expect(card).toContainText('<img src=x onerror=alert(1)>')
  await updateTask(paths, task.id, value => { value.state = 'done'; delete value.question })
})

test('a scheduled turn runs in the room that keeps it, notifies, and leaves a question open in that room unanswered', async () => {
  const waiting = await seedBot(app, 'Waiting schedule')
  const pending = await createTask(paths, 'Needs approval', waiting.id)
  await updateTask(paths, pending.id, task => { task.state = 'waiting'; task.question = 'May I send this?' })
  const ready = await seedBot(app, 'Scheduled fixture')
  const now = new Date()
  const kept = new Date(now.getTime() - 120_000)
  const schedule = { days: [], hour: now.getHours(), minute: now.getMinutes(), on: localDay(now) }
  await addBotTask(paths, waiting.id, { name: 'Keep waiting', goal: 'Scheduled reminder', schedule }, kept)
  await addBotTask(paths, ready.id, { name: 'Due now', goal: 'Summarize the deploy procedure for the team', schedule }, kept)
  const bots = (await loadBots(paths)).length
  page = await roomWindow(app, waiting.id)
  await page.getByTestId('bots-input').fill('Keep my draft')
  await expect.poll(async () => (await readNotices(paths)).filter(item => item.kind === 'scheduled' && !item.running && item.botId === ready.id).length, { timeout: 15_000 }).toBe(1)
  await expect(page.getByTestId('bots-input')).toHaveValue('Keep my draft')
  await expect.poll(async () => (await readNotices(paths)).filter(item => item.kind === 'scheduled' && !item.running && item.botId === waiting.id).length, { timeout: 15_000 }).toBe(1)
  await expect.poll(async () => (await listTasks(paths)).find(task => task.id === pending.id)).toMatchObject({ state: 'waiting', question: 'May I send this?' })
  await expect.poll(async () => (await listTasks(paths)).filter(task => task.botId === waiting.id && task.scheduled).map(task => task.state), { timeout: 20_000 }).toEqual(['done'])
  expect((await loadBots(paths)).find(bot => bot.id === waiting.id)?.tasks).toHaveLength(0)
  expect((await loadBots(paths)).find(bot => bot.id === ready.id)?.tasks).toHaveLength(0)
  expect(await loadBots(paths)).toHaveLength(bots)
  await updateTask(paths, pending.id, task => { task.state = 'done'; delete task.question })
})

test('a budget stop stays stopped with preserved progress and no completion claim', async () => {
  const bot = await createBot(paths, { name: 'Processing limit' })
  const task = await createTask(paths, 'Read the sources', bot.id)
  await updateTask(paths, task.id, saved => { saved.state = 'failed'; saved.log.push({ at: new Date().toISOString(), line: 'Stopped at the task token budget.' }) })
  await appendBotTurn(paths, bot.id, { role: 'user', text: 'Read the sources', at: new Date().toISOString() })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: 'The task token budget (300,000 tokens available for this turn) was reached. Work so far is preserved; inspect the current state before continuing.\n\nMovie A: 14:00; Movie B: Not verified — HTTP 403', at: new Date().toISOString() })
  page = await roomWindow(app, bot.id)
  await expect(page.locator('.bots-view')).toContainText('This task reached its processing limit and stopped.')
  await expect(page.locator('.bots-view').getByText('This task reached its processing limit and stopped.')).toHaveCount(1)
  await expect(page.locator('.bots-view .decision-card')).toHaveCount(0)
  await expect(page.locator('.bots-view')).toContainText('Movie B: Not verified')
  await expect(page.locator('.bots-view')).not.toContainText('tokens available')
  await expect(page.locator('.bots-view')).not.toContainText('Done ·')
})
