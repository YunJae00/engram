import { expect, test, type ElectronApplication } from '@playwright/test'
import { handBack, assign, NO_ERROR, peerWorld, say, visibleRows } from './peer-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const NAMES = ['모과', '산초', '오디', '머루']
const ASKED = '옥상 화분 네 줄 물 준 날을 한 줄씩 나눠서 확인해 줘'
const FIRST = '네 명한테 한 줄씩 맡길게요.'
const RESULT = '네 줄 다 확인했어요.'

test('a four-part job at work draws no card: one status line above the input names the bots at work and counts them down as each part lands, what a part handed back is under the request in its own room, and no unread badge on a teammate\'s list row', async () => {
  const world = await peerWorld('e2e-job-card', ['다래', ...NAMES], {
    다래: [[{ say: FIRST }, assign(...NAMES.map((who, at) => ({ who, brief: `옥상 화분 ${at + 1}번 줄 물 준 날 확인` })))], [{ say: RESULT }]],
    ...Object.fromEntries(NAMES.map((name, at) => [name, [[{ say: '물뿌리개 기록부터 볼게요.' }, { tool: 'search_memory', args: { query: `화분 ${at + 1}번 줄` } }, { wait: 3000 + at * 2500 }, handBack(`${at + 1}번 줄은 그저께 줬어요.`)]]])),
  })
  app = await world.launch()
  const mine = await say(app, world.bots['다래']!, ASKED)
  const now = mine.locator('.bots-write').getByTestId('bots-typing'), names = now.getByTestId('activity-names')
  await expect(names).toHaveText('모과 외 3명', { timeout: 30_000 })
  await expect(now).toHaveAttribute('role', 'status')
  await expect(now.getByTestId('activity-label')).toHaveText('작업 중')
  expect(await now.innerText()).not.toMatch(/[“”"']|물뿌리개|search_memory/)
  await expect(mine.getByTestId('bots-thread').getByTestId('bots-typing')).toHaveCount(0)
  await expect(mine.getByTestId('job-card')).toHaveCount(0)
  await expect(names).toHaveText('산초 외 2명', { timeout: 30_000 })
  await expect(now.getByTestId('activity-label')).toHaveText('작업 중')
  const list = await listWindow(app)
  for (const name of NAMES) await expect(list.locator('.list-row').filter({ has: list.locator('.list-row-name', { hasText: new RegExp(`^${name}$`) }) }).getByTestId('list-unread')).toHaveCount(0)
  await expect.poll(() => visibleRows(mine), { timeout: 60_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`, `봇:${RESULT}`])
  await expect(mine.getByTestId('bots-typing')).toHaveCount(0)
  await expect(mine.getByTestId('job-card')).toHaveCount(0)
  const theirs = await roomWindow(app, world.bots['모과']!.id)
  await expect(theirs.getByTestId('request-brief')).toHaveText('옥상 화분 1번 줄 물 준 날 확인')
  await expect(theirs.getByTestId('request-answer')).toHaveText('1번 줄은 그저께 줬어요.')
  await expect(theirs.getByTestId('request-outcome')).toHaveCount(0)
  await expect(theirs.getByText('물뿌리개 기록부터 볼게요.')).toHaveCount(0)
  for (const name of NAMES) await expect(list.locator('.list-row').filter({ has: list.locator('.list-row-name', { hasText: new RegExp(`^${name}$`) }) }).getByTestId('list-unread')).toHaveCount(0)
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})
