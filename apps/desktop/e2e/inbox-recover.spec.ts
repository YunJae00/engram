import { expect, test, type ElectronApplication } from '@playwright/test'
import { appendBotTurn, inboxFile, inboxTurnKey, openItems } from 'core'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dueNow, inboxWorld, said } from './inbox-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })
const garbage = Buffer.from('{"items":[{"id":"i-1","botId":\u0000\u0001 not json at all', 'utf8')
const CHROME = '[data-testid=chat-notice], [data-testid=bubble-resend], [data-testid=unhealthy-banner], [role=dialog], [role=alertdialog]'

test('a message waiting behind a held step survives an unreadable inbox file: it stays in view, is answered once, and the bad bytes are kept', async () => {
  const { paths, botId, launch } = await inboxWorld('e2e-inbox-recover')
  await dueNow(paths, botId, '아침 정리', '아침 일정 세 줄 정리')
  app = await launch('1500')
  let page = await roomWindow(app, botId)
  await expect(page.getByTestId('bubble-scheduled')).toBeVisible({ timeout: 30_000 })
  const input = page.getByTestId('bots-input')
  await input.fill('주차장 몇 시까지 열어?'); await input.press('Enter')
  await expect(page.getByTestId('inbox-note')).toHaveText('앞 일 끝나는 대로 읽을게요')
  await expect.poll(async () => (await openItems(paths, botId)).filter(item => item.kind === 'user' && item.state === 'queued').length).toBe(1)
  await app.close()
  const file = inboxFile(paths, botId)
  await writeFile(file, garbage)
  app = await launch('50')
  const list = await listWindow(app)
  page = await roomWindow(app, botId)
  const bubble = page.locator('.bubble-msg.user', { hasText: '주차장 몇 시까지 열어?' })
  await expect(bubble).toHaveCount(1)
  await expect(page.getByTestId('inbox-note')).toHaveText('앞 일 끝나는 대로 읽을게요')
  await expect(page.locator(CHROME)).toHaveCount(0)
  await expect(list.locator(CHROME)).toHaveCount(0)
  await expect.poll(async () => (await said(paths, botId)).filter(row => row === 'assistant 주차장 몇 시까지 열어? 답이에요.').length, { timeout: 90_000 }).toBe(1)
  await expect.poll(async () => (await openItems(paths, botId)).length, { timeout: 60_000 }).toBe(0)
  await page.waitForTimeout(1_500)
  const rows = await said(paths, botId)
  expect(rows.filter(row => row === 'user 주차장 몇 시까지 열어?')).toHaveLength(1)
  expect(rows.filter(row => row === 'assistant 주차장 몇 시까지 열어? 답이에요.')).toHaveLength(1)
  await expect(page.getByTestId('inbox-note')).toHaveCount(0)
  await expect(page.locator(CHROME)).toHaveCount(0)
  await expect(list.locator(CHROME)).toHaveCount(0)
  const kept = (await readdir(dirname(file))).filter(name => name.includes('.corrupt-'))
  expect(kept).toHaveLength(1)
  expect((await readFile(join(dirname(file), kept[0]!))).equals(garbage)).toBe(true)
})

async function lostMessage(prefix: string) {
  const made = await inboxWorld(prefix)
  await appendBotTurn(made.paths, made.botId, { role: 'user', text: '이 사진에 적힌 금액 더해 줘', at: new Date().toISOString(), attachments: ['3f2a9c1e-0000-4000-8000-00000000abcd-receipt.png'], inbox: 'i-lost', key: inboxTurnKey('i-lost') })
  await mkdir(dirname(inboxFile(made.paths, made.botId)), { recursive: true })
  await writeFile(inboxFile(made.paths, made.botId), garbage)
  return made
}

test('a message that cannot be rebuilt says so under its bubble and on its row, and sending again gets an answer', async () => {
  const { paths, botId, launch } = await lostMessage('e2e-inbox-lost')
  app = await launch('50')
  const list = await listWindow(app)
  const page = await roomWindow(app, botId)
  const note = page.getByTestId('inbox-note')
  await expect(note).toHaveText('이 메시지는 아직 못 읽었어요. 다시 보내 주세요.')
  await expect(note).toHaveAttribute('data-state', 'unresolved')
  await expect(list.getByTestId(`list-row-${botId}`).locator('.list-row-line')).toHaveText('답하지 못했어요')
  await expect(page.locator(CHROME)).toHaveCount(0)
  expect(await openItems(paths, botId)).toEqual([])
  const input = page.getByTestId('bots-input')
  await input.fill('모레 우산 챙겨야 해?'); await input.press('Enter')
  await expect.poll(async () => (await said(paths, botId)).at(-1), { timeout: 60_000 }).toBe('assistant 모레 우산 챙겨야 해? 답이에요.')
  await expect(note).toHaveText('이 메시지는 아직 못 읽었어요. 다시 보내 주세요.')
  await expect(list.getByTestId(`list-row-${botId}`).locator('.list-row-line')).toHaveText('답하지 못했어요')
  await input.fill('이 사진에 적힌 금액 더해 줘'); await input.press('Enter')
  await expect.poll(async () => (await said(paths, botId)).at(-1), { timeout: 60_000 }).toBe('assistant 이 사진에 적힌 금액 더해 줘 답이에요.')
  await expect(note).toHaveCount(0)
  await expect(list.getByTestId(`list-row-${botId}`).locator('.list-row-line')).not.toHaveText('답하지 못했어요')
  await expect(page.locator(CHROME)).toHaveCount(0)
})

test('with reduced motion the caption of a message that cannot be rebuilt appears without animating', async () => {
  const { botId, launch } = await lostMessage('e2e-inbox-lost-still')
  app = await launch('50')
  const page = await roomWindow(app, botId)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const note = page.getByTestId('inbox-note')
  await expect(note).toHaveText('이 메시지는 아직 못 읽었어요. 다시 보내 주세요.')
  const still = (node: Element) => { const style = getComputedStyle(node); return [style.transitionDuration, style.animationName] }
  expect(await note.evaluate(still)).toEqual(['0s', 'none'])
  expect(await page.locator('.bubble-msg.user', { hasText: '이 사진에 적힌 금액 더해 줘' }).evaluate(still)).toEqual(['0s', 'none'])
})
