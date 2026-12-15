import { expect, test, type ElectronApplication } from '@playwright/test'
import { appendBotTurn, changeTasks, createTask, loadBots, openItems } from 'core'
import { dueNow, inboxWorld, said } from './inbox-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

test('a schedule that comes due while the bot answers shows no error, counts on its row, and runs by itself afterwards', async () => {
  const { paths, botId, launch } = await inboxWorld('e2e-inbox-queue')
  app = await launch('1500')
  const list = await listWindow(app)
  const page = await roomWindow(app, botId)
  const input = page.getByTestId('bots-input')
  await input.fill('이번 주 할 일 뭐 남았지?'); await input.press('Enter')
  await expect(page.locator('.bubble-stop')).toBeVisible()
  await dueNow(paths, botId, '저녁 점검', '저녁 할 일 점검')
  await expect.poll(async () => (await openItems(paths, botId)).filter(item => item.kind === 'scheduled' && item.state === 'queued').length, { timeout: 15_000 }).toBe(1)
  const row = list.getByTestId(`list-row-${botId}`)
  await expect(row.locator('.list-row-line')).toHaveAttribute('data-queued', '1')
  await expect(row.locator('.list-row-main')).toHaveAttribute('aria-label', /차례를 기다려요 · 1개/)
  await expect(page.locator('[data-testid=chat-notice], [data-testid=bubble-resend], .bubble-msg.error')).toHaveCount(0)
  await expect(page.getByTestId('bubble-scheduled')).toHaveCount(0)
  await expect.poll(() => said(paths, botId), { timeout: 60_000 }).toEqual(['user 이번 주 할 일 뭐 남았지?', 'assistant 이번 주 할 일 뭐 남았지? 답이에요.', 'user* 저녁 할 일 점검', 'assistant 저녁 할 일 점검 답이에요.'])
  await expect(page.locator('.bubble-msg.assistant', { hasText: '저녁 할 일 점검 답이에요.' })).toHaveCount(1)
  await expect(row.locator('.list-row-line')).not.toHaveAttribute('data-queued', /./)
  await expect(page.locator('[data-testid=chat-notice], [data-testid=bubble-resend], .bubble-msg.error')).toHaveCount(0)
})

test('the quick bar takes a message for the primary bot while it is busy and it is answered after the current turn', async () => {
  const { paths, launch } = await inboxWorld('e2e-inbox-quick')
  const primary = (await loadBots(paths)).find(bot => bot.primary)!
  app = await launch('1500')
  const list = await listWindow(app)
  const page = await roomWindow(app, primary.id)
  await expect.poll(() => list.evaluate(() => window.engram.chatActive()), { timeout: 60_000 }).toEqual([])
  const input = page.getByTestId('bots-input')
  await input.fill('회의록 어디 뒀더라?'); await input.press('Enter')
  await expect(page.locator('.bubble-stop')).toBeVisible()
  expect(await list.evaluate(() => window.engram.quickBot('모레 기온도 봐 줘'))).toBe(primary.id)
  const asked = async () => (await said(paths, primary.id)).filter(row => row.includes('회의록 어디 뒀더라?') || row.includes('모레 기온도 봐 줘'))
  await expect.poll(asked, { timeout: 60_000 }).toEqual(['user 회의록 어디 뒀더라?', 'assistant 회의록 어디 뒀더라? 답이에요.', 'user 모레 기온도 봐 줘', 'assistant 모레 기온도 봐 줘 답이에요.'])
  await expect(page.locator('[data-testid=chat-notice], [data-testid=bubble-resend], .bubble-msg.error')).toHaveCount(0)
})

test('a schedule queued for a busy bot runs once after the app is closed and opened again', async () => {
  const { paths, botId, launch } = await inboxWorld('e2e-inbox-once')
  app = await launch('2500')
  let page = await roomWindow(app, botId)
  const input = page.getByTestId('bots-input')
  await input.fill('지난달 영수증 정리해 줘'); await input.press('Enter')
  await expect(page.locator('.bubble-stop')).toBeVisible()
  await dueNow(paths, botId, '약 알림', '저녁 약 챙기기')
  await expect.poll(async () => (await openItems(paths, botId)).filter(item => item.kind === 'scheduled' && item.state === 'queued').length, { timeout: 15_000 }).toBe(1)
  await app.close()
  app = await launch('50')
  page = await roomWindow(app, botId)
  await expect.poll(async () => (await said(paths, botId)).filter(row => row === 'assistant 저녁 약 챙기기 답이에요.').length, { timeout: 90_000 }).toBe(1)
  await expect.poll(async () => (await openItems(paths, botId)).length, { timeout: 60_000 }).toBe(0)
  await page.waitForTimeout(1_500)
  const rows = await said(paths, botId)
  expect(rows.filter(row => row === 'user* 저녁 약 챙기기')).toHaveLength(1)
  expect(rows.filter(row => row === 'assistant 저녁 약 챙기기 답이에요.')).toHaveLength(1)
  expect((await loadBots(paths)).find(bot => bot.id === botId)?.tasks ?? []).toHaveLength(0)
})

test('a result that came back while the bot was answering is told before a schedule that was queued earlier', async () => {
  test.setTimeout(480_000)
  const { paths, botId, launch } = await inboxWorld('e2e-inbox-result')
  const at = new Date().toISOString()
  await appendBotTurn(paths, botId, { role: 'user', text: '체육관 대관 조건 알아봐 줘', at })
  await appendBotTurn(paths, botId, { role: 'assistant', text: '알아보고 있어요.', at })
  const job = await createTask(paths, '체육관 대관 조건 알아봐 줘', botId)
  await changeTasks(paths, tasks => {
    const task = tasks.find(one => one.id === job.id)!
    Object.assign(task, { turns: 1, answered: true, result: '알아보고 있어요.', awaitingEmployees: true, team: { members: [{ id: 'm1', parentId: null, depth: 1, role: 'helper', brief: '체육관 대관 조건', lookup: true, background: true, state: 'done', result: '평일 저녁은 두 시간에 삼만 원이에요 https://gym.example/rent', sessionKey: `team-${job.id}-m1`, hiredAt: at, finishedAt: at }], hires: 1, maxHires: 8, maxDepth: 3, big: false } })
    task.state = 'waiting'
  })
  app = await launch('4500')
  const page = await roomWindow(app, botId)
  const input = page.getByTestId('bots-input')
  await input.fill('그동안 챙길 물건 적어 줘'); await input.press('Enter')
  await expect(page.locator('.bubble-stop')).toBeVisible()
  await dueNow(paths, botId, '물 마시기', '물 한 잔 마시기')
  await expect.poll(async () => (await openItems(paths, botId)).filter(item => item.kind === 'scheduled' && item.state === 'queued').length, { timeout: 15_000 }).toBe(1)
  await expect.poll(async () => (await openItems(paths, botId)).filter(item => item.kind === 'bot_reply' && item.state === 'queued').length, { timeout: 40_000 }).toBe(1)
  await expect.poll(async () => (await openItems(paths, botId)).length, { timeout: 360_000 }).toBe(0)
  const rows = (await said(paths, botId)).slice(2)
  const answered = rows.indexOf('assistant 그동안 챙길 물건 적어 줘 답이에요.'), scheduled = rows.indexOf('user* 물 한 잔 마시기')
  expect(answered, JSON.stringify(rows)).toBeGreaterThan(-1)
  expect(scheduled, JSON.stringify(rows)).toBeGreaterThan(answered + 1)
  expect(rows.slice(answered + 1, scheduled).every(row => row.startsWith('assistant ')), JSON.stringify(rows)).toBe(true)
  expect(rows.at(-1)).toBe('assistant 물 한 잔 마시기 답이에요.')
})
