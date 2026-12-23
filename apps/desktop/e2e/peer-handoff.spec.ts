import { expect, test, type ElectronApplication } from '@playwright/test'
import { openItems } from 'core'
import { assign, handBack, jobs, NO_ERROR, peerWorld, room, say, visibleRows } from './peer-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

test('a lookup handed to another bot is followed in the asking room through one item and comes back there as one result, while the other room keeps one log line and still takes its own questions', async () => {
  const world = await peerWorld('e2e-peer-handoff', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '망원동 철물점 여는 시간 찾기' })], [{ say: '도경이 찾아왔어요. 철물점은 오전 아홉 시부터 해요.' }]],
    도경: [[{ say: '철물점 시간 찾아볼게요.' }, { wait: 2500 }, handBack('망원 철물점은 오전 아홉 시부터 해요.', 'https://shop.example/hours')], [{ say: '| 가게 | 여는 시간 |\n|---|---|\n| 망원 철물점 | 9시 |' }]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const asked = Date.now()
  const mine = await say(app, sender!, '망원동 철물점 몇 시에 여는지 도경한테 알아봐 달라고 해')
  await expect(mine.getByText('도경한테 맡길게요.')).toBeVisible({ timeout: 20_000 })
  const marker = mine.getByTestId('sent-marker')
  await expect(marker).toBeVisible()
  await expect(marker).toContainText('도경')
  expect(Date.now() - asked).toBeLessThan(20_000)
  const theirs = await roomWindow(app, receiver!.id)
  await expect.poll(() => visibleRows(theirs), { timeout: 20_000 }).toEqual(['기록:하람이 맡긴 일'])
  await expect(marker).toHaveAttribute('data-state', 'done', { timeout: 30_000 })
  await expect(marker.getByTestId('sent-status')).toHaveText('끝냈어요')
  await expect.poll(() => visibleRows(mine), { timeout: 30_000 }).toEqual(['나:망원동 철물점 몇 시에 여는지 도경한테 알아봐 달라고 해', '봇:도경한테 맡길게요.', '항목:도경·끝냈어요', '봇:도경이 찾아왔어요. 철물점은 오전 아홉 시부터 해요.'])
  await expect.poll(() => room(world.paths, sender!), { timeout: 30_000 }).toEqual(['나>망원동 철물점 몇 시에 여는지 도경한테 알아봐 달라고 해', '도경한테 맡길게요.', '→도경', '도경이 찾아왔어요. 철물점은 오전 아홉 시부터 해요.'])
  await expect.poll(() => room(world.paths, receiver!)).toEqual(['하람>망원동 철물점 여는 시간 찾기'])
  expect(await visibleRows(theirs)).toEqual(['기록:하람이 맡긴 일'])
  const job = (await jobs(world.paths, sender!))[0]!
  expect(job.team!.members.map(m => [m.role, m.sessionKey])).toEqual([['도경', '']])
  await expect.poll(async () => (await jobs(world.paths, receiver!)).map(task => [task.state, task.from?.botId]), { timeout: 20_000 }).toEqual([['done', sender!.id]])
  await say(app, receiver!, '그거 표로 다시 줘')
  await expect(theirs.locator('table')).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await room(world.paths, receiver!)).slice(0, 2), { timeout: 30_000 }).toEqual(['하람>망원동 철물점 여는 시간 찾기', '나>그거 표로 다시 줘'])
  expect((await visibleRows(theirs)).slice(0, 2)).toEqual(['기록:하람이 맡긴 일', '나:그거 표로 다시 줘'])
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('work handed to a busy bot waits its turn, its log line says so, then it runs by itself and the item follows it to done', async () => {
  const world = await peerWorld('e2e-peer-busy', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '합정역 꽃집 닫는 시간 찾기' })], [{ say: '도경이 알려줬어요. 꽃집은 저녁 8시에 닫아요.' }]],
    도경: [[{ wait: 9000 }, { say: '어제 회의록은 공유 폴더에 있어요.' }], [{ say: '꽃집 시간 볼게요.' }, { wait: 2500 }, handBack('합정 꽃집은 저녁 8시에 닫아요.')]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const theirs = await say(app, receiver!, '어제 회의록 어디 있지?')
  await expect(theirs.locator('.bubble-stop')).toBeVisible()
  const mine = await say(app, sender!, '합정역 꽃집 몇 시에 닫는지 도경한테 물어봐 줘')
  const marker = mine.getByTestId('sent-marker')
  await expect(marker).toHaveAttribute('data-state', 'queued', { timeout: 20_000 })
  await expect(marker.getByTestId('sent-status')).toHaveText('차례를 기다려요')
  await expect(theirs.getByTestId('sent-quiet')).toHaveText('하던 일 끝나면 볼게요')
  expect((await openItems(world.paths, receiver!.id)).map(item => `${item.kind}:${item.state}`)).toEqual(['user:claimed', 'bot:queued'])
  await expect(marker).toHaveAttribute('data-state', 'running', { timeout: 30_000 })
  await expect(marker.getByTestId('sent-status')).toHaveText('하고 있어요')
  await expect(theirs.getByTestId('sent-quiet')).toHaveCount(0)
  await expect(marker).toHaveAttribute('data-state', 'done', { timeout: 30_000 })
  await expect.poll(() => room(world.paths, receiver!), { timeout: 30_000 }).toEqual(['나>어제 회의록 어디 있지?', '하람>합정역 꽃집 닫는 시간 찾기', '어제 회의록은 공유 폴더에 있어요.'])
  expect(await visibleRows(theirs)).toEqual(['나:어제 회의록 어디 있지?', '기록:하람이 맡긴 일', '봇:어제 회의록은 공유 폴더에 있어요.'])
  await expect.poll(() => visibleRows(mine), { timeout: 30_000 }).toEqual(['나:합정역 꽃집 몇 시에 닫는지 도경한테 물어봐 줘', '봇:도경한테 맡길게요.', '항목:도경·끝냈어요', '봇:도경이 알려줬어요. 꽃집은 저녁 8시에 닫아요.'])
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('a note sent with no reply expected leaves one log line in the other bot\'s room, never starts that bot, and brings no result back', async () => {
  const world = await peerWorld('e2e-peer-note', ['하람', '도경'], {
    하람: [[{ say: '도경한테 메모 남길게요.' }, assign({ who: '도경', brief: '금요일 회식은 한 시 반으로 옮겼어요', reply: false })]],
    도경: [[{ say: '이 말은 나오면 안 돼요.' }]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const list = await listWindow(app)
  const mine = await say(app, sender!, '금요일 회식을 한 시 반으로 옮겼다고 도경한테 메모만 남겨')
  await expect(mine.getByText('도경한테 메모 남길게요.')).toBeVisible({ timeout: 20_000 })
  const theirs = await roomWindow(app, receiver!.id)
  await expect.poll(() => visibleRows(theirs), { timeout: 20_000 }).toEqual(['기록:하람이 맡긴 일'])
  await theirs.getByTestId('request-line').getByRole('button').click()
  await expect(theirs.getByTestId('request-brief')).toHaveText('금요일 회식은 한 시 반으로 옮겼어요')
  await expect.poll(async () => (await jobs(world.paths, sender!))[0]?.state, { timeout: 30_000 }).toBe('done')
  await expect(list.getByTestId(`list-row-${receiver!.id}`).locator('[data-working]')).toHaveCount(0)
  await mine.waitForTimeout(3_000)
  await expect.poll(() => room(world.paths, receiver!), { timeout: 20_000 }).toEqual(['하람>금요일 회식은 한 시 반으로 옮겼어요'])
  await expect.poll(() => room(world.paths, sender!), { timeout: 20_000 }).toEqual(['나>금요일 회식을 한 시 반으로 옮겼다고 도경한테 메모만 남겨', '도경한테 메모 남길게요.', '→도경'])
  expect(await visibleRows(mine)).toEqual(['나:금요일 회식을 한 시 반으로 옮겼다고 도경한테 메모만 남겨', '봇:도경한테 메모 남길게요.', '항목:도경·끝냈어요'])
  expect(await jobs(world.paths, receiver!)).toEqual([])
  expect(await openItems(world.paths, receiver!.id)).toEqual([])
  await expect(theirs.locator('.bubble-stop')).toHaveCount(0)
})
