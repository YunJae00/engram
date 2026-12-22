import { expect, test, type ElectronApplication } from '@playwright/test'
import { appendBotTurn } from 'core'
import { NO_ERROR, peerWorld, room, visibleRows } from './peer-world.js'
import { roomWindow } from './room-window.mjs'
import { closeTestApp } from './navigation.js'

let app: ElectronApplication | undefined
test.afterEach(async () => { await closeTestApp(app); app = undefined })

const ACK = '회비 장부 파일 만들게요.'
const ASIDE = '한 시간은 몇 초야?'
const ASIDE_ANSWER = '한 시간은 3,600초예요.'
const MADE = '회비 장부를 만들었어요.'
const RESULT = '동아리 회비 장부를 파일로 만들었어요.'

const LIVE = '[data-testid=bots-typing]'
const latin = (text: string): string[] => text.replaceAll('회비 장부.csv', '').match(/[A-Za-z_]+/g) ?? []

test('a file the bot makes runs as its own work: the ack shows at once, a question sent meanwhile is answered while it works, and one answer card with the file card follows', async () => {
  const world = await peerWorld('e2e-own-work', ['누리'], { 누리: [
    [{ say: ACK }, { tool: 'build', args: { what: '동아리 회비 장부' } }],
    [{ tool: 'file_create_copy', args: { name: '회비 장부.csv', content: '이름,회비\n하린,10000\n도경,10000\n' } }, { wait: 6_000 }, { say: MADE }],
    [{ say: ASIDE_ANSWER }],
    [{ say: RESULT }],
  ] })
  const bot = world.bots['누리']!
  await appendBotTurn(world.paths, bot.id, { role: 'assistant', text: '안녕하세요, 누리예요.', at: new Date(Date.now() - 60_000).toISOString() })
  app = await world.launch()
  const page = await roomWindow(app, bot.id)
  const input = page.getByTestId('bots-input')
  await input.fill('동아리 회비 장부 파일로 정리해 줘')
  const sent = Date.now()
  await input.press('Enter')
  await expect(page.locator('.bubble-msg.assistant', { hasText: ACK })).toBeVisible()
  expect(Date.now() - sent).toBeLessThan(2_000)
  const thread = page.getByTestId('bots-thread'), line = page.locator(LIVE), stop = page.locator('.bubble-stop')
  const lastRow = () => thread.evaluate((root, live) => { const rows = [...root.querySelectorAll(`.bubble-msg, ${live}`)]; return rows.at(-1)?.matches(live) ?? false }, LIVE)
  await expect(line).toHaveText('회비 장부.csv 저장하는 중')
  await expect(page.locator(`${LIVE} .avatar, .bubble-turn:has(${LIVE}) .avatar`)).toHaveAttribute('data-state', 'working')
  await expect(page.getByTestId('room-head').locator('.room-face .avatar')).toHaveAttribute('data-state', 'working')
  await expect(stop).toBeVisible()
  expect(await lastRow()).toBe(true)
  await input.fill(ASIDE)
  await input.press('Enter')
  await expect(page.locator('.bubble-msg.assistant', { hasText: ASIDE_ANSWER })).toBeVisible({ timeout: 4_000 })
  await expect(page.locator('.bubble-msg.assistant', { hasText: RESULT })).toHaveCount(0)
  await expect(line).toHaveCount(1)
  await expect(stop).toBeVisible()
  expect(await lastRow()).toBe(true)
  expect(latin(await thread.innerText())).toEqual([])
  await page.reload()
  await expect(line).toHaveText('회비 장부.csv 저장하는 중')
  await expect(stop).toBeVisible()
  const card = page.getByTestId('answer-file').filter({ hasText: '회비 장부.csv' })
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.bubble-msg.assistant', { hasText: RESULT })).toHaveCount(1)
  await expect(line).toHaveCount(0)
  await expect(stop).toHaveCount(0)
  await expect(page.getByTestId('sent-marker')).toHaveCount(0)
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
  await expect.poll(() => room(world.paths, bot)).toEqual(['안녕하세요, 누리예요.', '나>동아리 회비 장부 파일로 정리해 줘', ACK, `나>${ASIDE}`, ASIDE_ANSWER, expect.stringContaining(RESULT)])
  expect((await visibleRows(page)).filter(row => row.startsWith('항목:'))).toEqual([])
})
