import { expect, test, type ElectronApplication } from '@playwright/test'
import { handBack, assign, NO_ERROR, peerWorld, say, visibleRows } from './peer-world.js'
import { listWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const NAMES = ['모과', '산초', '오디', '머루']
const ASKED = '옥상 화분 네 줄 물 준 날을 한 줄씩 나눠서 확인해 줘'
const FIRST = '네 명한테 한 줄씩 맡길게요.'
const RESULT = '네 줄 다 확인했어요.'

test('a four-part job is one card: a row per part that changes state on its own, a counted head line, the same node when a part lands, and no unread badge on a teammate\'s list row', async () => {
  const world = await peerWorld('e2e-job-card', ['다래', ...NAMES], {
    다래: [[{ say: FIRST }, assign(...NAMES.map((who, at) => ({ who, brief: `옥상 화분 ${at + 1}번 줄 물 준 날 확인` })))], [{ say: RESULT }]],
    ...Object.fromEntries(NAMES.map((name, at) => [name, [[{ say: '물뿌리개 기록부터 볼게요.' }, { tool: 'search_memory', args: { query: `화분 ${at + 1}번 줄` } }, { wait: 3000 + at * 2500 }, handBack(`${at + 1}번 줄은 그저께 줬어요.`)]]])),
  })
  app = await world.launch()
  const mine = await say(app, world.bots['다래']!, ASKED)
  const card = mine.getByTestId('job-card'), rows = card.getByTestId('job-row')
  await expect(rows).toHaveCount(4, { timeout: 30_000 })
  await expect(card).toHaveCount(1)
  await card.evaluate(node => { (node as unknown as { first: boolean }).first = true })
  await expect(card.getByTestId('job-head')).toHaveText('4명 중 0명 끝났어요')
  await expect(card.getByTestId('job-step').first()).toHaveText('전에 나눈 얘기 살펴보는 중')
  expect(await card.innerText()).not.toMatch(/[“”"']|물뿌리개|search_memory/)
  await expect(card.getByTestId('job-head')).toHaveText('4명 중 1명 끝났어요', { timeout: 30_000 })
  expect(await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-state')))).toEqual(['done', 'running', 'running', 'running'])
  expect(await card.evaluate(node => (node as unknown as { first?: boolean }).first)).toBe(true)
  const list = await listWindow(app)
  for (const name of NAMES) await expect(list.locator('.list-row').filter({ has: list.locator('.list-row-name', { hasText: new RegExp(`^${name}$`) }) }).getByTestId('list-unread')).toHaveCount(0)
  await expect.poll(() => visibleRows(mine), { timeout: 60_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`, ...NAMES.map(name => `항목:${name}·끝났어요`), `봇:${RESULT}`])
  await expect(card.getByTestId('job-head')).toHaveText('4명 중 4명 끝났어요')
  await expect(mine.getByTestId('job-card')).toHaveCount(1)
  expect(await card.evaluate(node => (node as unknown as { first?: boolean }).first)).toBe(true)
  await expect(card.getByTestId('job-step')).toHaveCount(0)
  await rows.first().getByRole('button').click()
  await expect(rows.first().getByTestId('job-brief')).toHaveText('옥상 화분 1번 줄 물 준 날 확인')
  for (const name of NAMES) await expect(list.locator('.list-row').filter({ has: list.locator('.list-row-name', { hasText: new RegExp(`^${name}$`) }) }).getByTestId('list-unread')).toHaveCount(0)
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})
