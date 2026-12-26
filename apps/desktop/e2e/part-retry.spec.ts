import { expect, test, type ElectronApplication } from '@playwright/test'
import { assign, handBack, jobs, NO_ERROR, peerWorld, say, visibleRows } from './peer-world.js'
import { roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const ASK = '성산동 자전거 수리점 몇 시에 여는지 도경한테 알아봐 달라고 해'
const BRIEF = '성산동 자전거 수리점 여는 시간 찾기'
const CAUSE = '웹 페이지를 열 수 없었어요.'

test('a handed-out part that could not open a page says why once in both rooms, and sending it again takes the item away while the bot works and brings its answer under the request', async () => {
  const world = await peerWorld('e2e-part-retry', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: BRIEF })], [{ say: '도경이 웹 페이지를 열지 못해서 못 알아왔어요.' }], [{ say: '도경이 알아왔어요. 수리점은 열 시에 열어요.' }]],
    도경: [[{ tool: 'open_page', args: { url: 'http://127.0.0.1:9/hours' } }], [{ wait: 2500 }, handBack('성산 자전거 수리점은 열 시에 열어요.', 'https://bike.example/hours')]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const mine = await say(app, sender!, ASK)
  const marker = mine.getByTestId('job-row')
  await expect(marker).toHaveAttribute('data-state', 'failed', { timeout: 45_000 })
  await expect(marker.getByTestId('job-state')).toHaveText('못 끝냈어요')
  await expect(marker.getByTestId('job-cause')).toHaveText(`${CAUSE} 다시 시도`)
  await expect(mine.getByText('도경이 웹 페이지를 열지 못해서 못 알아왔어요.')).toBeVisible({ timeout: 30_000 })
  const theirs = await roomWindow(app, receiver!.id)
  await expect.poll(() => visibleRows(theirs)).toEqual(['기록:하람이 맡긴 일'])
  const line = theirs.getByTestId('request-line')
  await expect(line.getByTestId('request-brief').locator('p')).toHaveText([BRIEF])
  await expect(line.getByTestId('request-answer')).toHaveCount(0)
  await expect(line.getByTestId('request-outcome')).toHaveText(CAUSE)
  await expect(line.getByTestId('request-retry')).toHaveText('다시 시도')
  await expect(theirs.getByText(CAUSE)).toHaveCount(1)
  expect(await line.innerText()).not.toMatch(/[A-Za-z]/)
  await line.getByTestId('request-retry').click()
  await expect(mine.getByTestId('activity-names')).toContainText('도경', { timeout: 20_000 })
  await expect(mine.getByTestId('job-card')).toHaveCount(0)
  await expect(line.getByTestId('request-retry')).toHaveCount(0)
  await expect(line.getByTestId('request-answer')).toHaveText('성산 자전거 수리점은 열 시에 열어요.', { timeout: 30_000 })
  await expect(mine.getByTestId('job-row')).toHaveCount(0)
  await expect(line.getByTestId('request-outcome')).toHaveCount(0)
  await expect(line.getByTestId('request-retry')).toHaveCount(0)
  await expect(mine.getByTestId('job-retry')).toHaveCount(0)
  await expect.poll(() => visibleRows(mine), { timeout: 30_000 }).toEqual([`나:${ASK}`, '봇:도경한테 맡길게요.', '봇:도경이 알아왔어요. 수리점은 열 시에 열어요.'])
  await expect(mine.getByTestId('bots-typing')).toHaveCount(0)
  await expect.poll(() => visibleRows(theirs)).toEqual(['기록:하람이 맡긴 일', '봇:성산 자전거 수리점은 열 시에 열어요.'])
  await expect.poll(async () => (await jobs(world.paths, sender!)).map(task => task.team!.members.map(m => [m.role, m.attempts?.length]))).toEqual([[['도경', 1]]])
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})
