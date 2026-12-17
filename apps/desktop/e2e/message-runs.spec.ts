import { expect, test, type ElectronApplication } from '@playwright/test'
import { appendBotTurn, changeRooms, newRoom } from 'core'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { peerWorld, visibleRows } from './peer-world.js'
import { windowPng, windowSize } from './navigation.js'
import { listWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

test('a group thread reads like a messenger: every run shows its time once at its end, and a failed turn still opens with its member\'s face and name', async () => {
  const world = await peerWorld('e2e-message-runs', ['한결', '하윤', '도담', '이솔'], {
    이솔: [[{ say: '북악 스카이웨이도 걷기 편해요.' }]],
  })
  const [hayun, dodam, isol] = ['하윤', '도담', '이솔'].map(name => { const bot = world.bots[name]; if (!bot) throw new Error(name); return bot })
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom([hayun!.id, dodam!.id, isol!.id], bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value.id
  const earlier = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  await appendBotTurn(world.paths, group, { role: 'user', text: '토요일 산책 코스 하나씩 골라 봐', at: earlier(5) })
  await appendBotTurn(world.paths, group, { role: 'assistant', text: '한강 쪽이 좋겠어요.', at: earlier(5), by: { id: hayun!.id, name: '하윤' } })
  await appendBotTurn(world.paths, group, { role: 'assistant', text: '여의도까지 이어 걸어도 돼요.', at: earlier(5), by: { id: hayun!.id, name: '하윤' } })
  await appendBotTurn(world.paths, group, { role: 'assistant', text: 'socket hang up', error: true, at: earlier(4), by: { id: dodam!.id, name: '도담' } })
  app = await world.launch()
  const list = await listWindow(app)
  await windowSize(app, list, 1600, 900)
  const pane = list.locator('[data-testid=main-room]')
  await list.getByTestId(`list-row-${group}`).click()
  await pane.locator(`[data-room="${group}"]`).waitFor({ state: 'attached' })
  await pane.getByTestId('bots-input').fill('@이솔 너는 어디가 좋아')
  await pane.getByTestId('bots-input').press('Enter')
  const thread = pane.getByTestId('bots-thread')
  await expect.poll(async () => await visibleRows(thread), { timeout: 30_000 }).toEqual(['나:토요일 산책 코스 하나씩 골라 봐', '봇:한강 쪽이 좋겠어요.', '봇:여의도까지 이어 걸어도 돼요.', '나:@이솔 너는 어디가 좋아', '봇:북악 스카이웨이도 걷기 편해요.'])
  await expect(pane.getByTestId('bots-typing')).toHaveCount(0, { timeout: 30_000 })
  await expect(pane.getByTestId('bubble-speaker')).toHaveText(['하윤', '도담', '이솔'])
  await expect(pane.locator('.bubble-turn.theirs:has([data-testid=bubble-failed]) [data-testid=bubble-speaker]')).toHaveText('도담')
  const name = await pane.locator('.bubble-turn.theirs:has([data-testid=bubble-failed]) .bubble-speaker > span:not(.avatar)').boundingBox()
  const line = await pane.getByTestId('bubble-failed').boundingBox()
  expect(Math.abs(line!.x - name!.x)).toBeLessThan(4)
  const turns = pane.locator('.bubble-turn')
  await expect(turns).toHaveCount(6)
  const stamped = await turns.evaluateAll(nodes => nodes.map(node => !!node.querySelector(':scope > [data-testid=bubble-stamp]')))
  expect(stamped).toEqual([true, false, true, true, true, true])
  await expect(pane.getByTestId('bubble-stamp').first()).toHaveText(/^오[전후] \d{1,2}:\d{2}$/)
  await expect(pane.getByTestId('bubble-stamp').first()).toBeVisible()
  await mkdir(SHOTS, { recursive: true })
  await writeFile(`${SHOTS}B4-3-times.png`, await windowPng(app, list))
  await pane.getByTestId('bubble-failed').scrollIntoViewIfNeeded()
  await writeFile(`${SHOTS}B10-1-failed-in-group.png`, await windowPng(app, list))
})
