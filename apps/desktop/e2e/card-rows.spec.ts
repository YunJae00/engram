import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createTask, listTasks, updateTask, type Bot } from 'core'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { peerWorld, visibleRows } from './peer-world.js'
import { windowPng, windowSize } from './navigation.js'
import { listWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
const ASKED = '카드:“가마 예약” 눌러도 될까요?'
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

async function open(bot: Bot): Promise<Page> {
  const list = await listWindow(app!)
  await windowSize(app!, list, 1200, 800)
  await list.getByTestId(`list-row-${bot.id}`).click()
  await list.locator(`[data-testid=main-room] [data-room="${bot.id}"]`).waitFor({ state: 'attached' })
  return list
}
const thread = (list: Page) => list.locator('[data-testid=main-room]').getByTestId('bots-thread')

test('an allowed card stays where it stood as one line, also after a relaunch', async () => {
  const world = await peerWorld('e2e-card-rows-allowed', ['도예'], { 도예: [[{ say: '가마 예약했어요.' }]] })
  const bot = world.bots['도예']!
  const at = new Date().toISOString()
  await appendBotTurn(world.paths, bot.id, { role: 'user', text: '토요일 가마 잡아 줘', at })
  const task = await createTask(world.paths, '토요일 가마 잡아 줘', bot.id)
  await updateTask(world.paths, task.id, t => { t.state = 'waiting'; t.approvals.push({ id: 'kiln', words: '가마 예약', url: 'https://kiln.example/book', host: 'kiln.example', at }) })
  app = await world.launch()
  let list = await open(bot)
  await expect.poll(() => visibleRows(thread(list)), { timeout: 30_000 }).toEqual(['나:토요일 가마 잡아 줘', ASKED])
  await list.getByTestId('task-approval-kiln').locator('button.primary').click()
  const settled = ['나:토요일 가마 잡아 줘', '결정:“가마 예약” 눌러도 될까요? · 허용함', '봇:가마 예약했어요.']
  await expect.poll(() => visibleRows(thread(list)), { timeout: 30_000 }).toEqual(settled)
  await expect.poll(async () => (await listTasks(world.paths)).find(t => t.id === task.id)?.approvals.map(a => a.answer)).toEqual(['approve'])
  await app.close()

  app = await world.launch()
  list = await open(bot)
  await expect.poll(() => visibleRows(thread(list)), { timeout: 30_000 }).toEqual(settled)
  await expect(list.getByTestId('task-approvals')).toHaveCount(0)
  await mkdir(SHOTS, { recursive: true })
  await list.evaluate(() => Promise.all(document.getAnimations().filter(one => Number.isFinite(one.effect?.getComputedTiming().endTime)).map(one => one.finished)))
  await writeFile(`${SHOTS}B11-1-settled-approved.png`, await windowPng(app, list))
})

test('a routine\'s card nobody answered for 30 minutes reads expired and its action is not done', async () => {
  const world = await peerWorld('e2e-card-rows-expired', ['도예'], { 도예: [[{ say: '가마 예약은 하지 않았어요.' }]] })
  const bot = world.bots['도예']!
  const at = new Date(Date.now() - 31 * 60_000).toISOString()
  const task = await createTask(world.paths, '매주 토요일 가마 잡기', bot.id)
  await updateTask(world.paths, task.id, t => { t.state = 'waiting'; t.scheduled = true; t.approvals.push({ id: 'kiln', words: '가마 예약', url: 'https://kiln.example/book', host: 'kiln.example', at }) })
  app = await world.launch()
  const list = await open(bot)
  await expect.poll(() => visibleRows(thread(list)), { timeout: 30_000 }).toEqual(['결정:“가마 예약” 눌러도 될까요? · 시간이 지났어요', '봇:가마 예약은 하지 않았어요.'])
  await expect(list.getByTestId('task-approvals')).toHaveCount(0)
  const card = (await listTasks(world.paths)).find(t => t.id === task.id)!.approvals[0]!
  expect([card.answer, card.settled, card.ended]).toEqual(['decline', true, 'expired'])
  await mkdir(SHOTS, { recursive: true })
  await list.evaluate(() => Promise.all(document.getAnimations().filter(one => Number.isFinite(one.effect?.getComputedTiming().endTime)).map(one => one.finished)))
  await writeFile(`${SHOTS}B11-2-expired.png`, await windowPng(app, list))
})
