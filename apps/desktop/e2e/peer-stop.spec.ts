import { expect, test, type ElectronApplication } from '@playwright/test'
import { listTasks, openItems } from 'core'
import { assign, jobs, NO_ERROR, peerWorld, room, say, visibleRows } from './peer-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

test('a stop word in the room that handed work to two bots stops both within three seconds, with one stop line and no error anywhere', async () => {
  const world = await peerWorld('e2e-peer-stop', ['하람', '도경', '은솔'], {
    하람: [[{ say: '도경, 은솔한테 나눠 맡길게요.' }, assign({ who: '도경', brief: '망원시장 과일 가게 값 보기' }, { who: '은솔', brief: '망원시장 생선 가게 값 보기' })]],
    도경: [[{ say: '과일 값 볼게요.' }, { wait: 120_000 }]],
    은솔: [[{ say: '생선 값 볼게요.' }, { wait: 120_000 }]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: second, 은솔: third } = world.bots
  const list = await listWindow(app)
  const mine = await say(app, sender!, '망원시장 과일이랑 생선 값을 도경, 은솔한테 나눠 알아봐 줘')
  await expect(mine.getByTestId('sent-marker')).toHaveCount(2, { timeout: 30_000 })
  await expect.poll(async () => (await openItems(world.paths)).map(item => `${item.kind}:${item.state}`).sort(), { timeout: 30_000 }).toEqual(['bot:claimed', 'bot:claimed'])
  const theirs = await roomWindow(app, second!.id), others = await roomWindow(app, third!.id)
  const input = mine.getByTestId('bots-input')
  await input.fill('멈춰')
  const stopped = Date.now()
  await input.press('Enter')
  await expect(mine.getByText('멈췄어요.', { exact: true })).toHaveCount(1, { timeout: 3_000 })
  await expect.poll(async () => (await listTasks(world.paths)).every(task => task.state === 'stopped'), { timeout: 3_000 }).toBe(true)
  expect(Date.now() - stopped).toBeLessThan(3_000)
  for (const marker of await mine.getByTestId('sent-marker').all()) { await expect(marker).toHaveAttribute('data-state', 'stopped'); await expect(marker.getByTestId('sent-status')).toHaveText('멈췄어요') }
  expect(await visibleRows(mine)).toEqual(['나:망원시장 과일이랑 생선 값을 도경, 은솔한테 나눠 알아봐 줘', '봇:도경, 은솔한테 나눠 맡길게요.', '항목:도경·멈췄어요', '항목:은솔·멈췄어요', '나:멈춰', '봇:멈췄어요.'])
  for (const page of [theirs, others]) {
    await expect.poll(() => visibleRows(page)).toEqual(['기록:하람이 맡긴 일'])
    await expect(page.getByTestId('sent-quiet')).toHaveText('멈췄어요')
  }
  await expect(list.locator('[data-working]')).toHaveCount(0, { timeout: 10_000 })
  for (const page of [mine, theirs, others]) await expect(page.locator(NO_ERROR)).toHaveCount(0)
  await expect.poll(async () => (await room(world.paths, sender!)).filter(line => line === '멈췄어요.'), { timeout: 20_000 }).toHaveLength(1)
  await expect.poll(() => room(world.paths, second!)).toEqual(['하람>망원시장 과일 가게 값 보기'])
  await expect.poll(() => room(world.paths, third!)).toEqual(['하람>망원시장 생선 가게 값 보기'])
  expect((await listTasks(world.paths)).filter(task => task.state === 'failed')).toEqual([])
  expect(await openItems(world.paths)).toEqual([])
})

test('Esc in the room of a bot that works another bot\'s request stops only that work, and the sender says in one result that this part was stopped', async () => {
  const world = await peerWorld('e2e-peer-esc', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '합정동 수선집 휴무일 찾기' })], [{ say: '도경 쪽은 멈췄어요.' }]],
    도경: [[{ say: '휴무일 볼게요.' }, { wait: 120_000 }]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const mine = await say(app, sender!, '합정동 수선집 쉬는 날 도경한테 알아봐 달라고 해')
  const marker = mine.getByTestId('sent-marker')
  await expect(marker).toHaveAttribute('data-state', 'running', { timeout: 30_000 })
  const theirs = await roomWindow(app, receiver!.id)
  await expect(theirs.locator('.bubble-stop')).toBeVisible({ timeout: 30_000 })
  await theirs.getByTestId('bots-input').press('Escape')
  await expect(theirs.getByText('멈췄어요.', { exact: true })).toHaveCount(1, { timeout: 5_000 })
  await expect(marker).toHaveAttribute('data-state', 'stopped', { timeout: 15_000 })
  await expect(marker.getByTestId('sent-status')).toHaveText('멈췄어요')
  await expect(mine.getByText('도경 쪽은 멈췄어요.')).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await room(world.paths, sender!)).filter(line => line === '도경 쪽은 멈췄어요.').length, { timeout: 15_000 }).toBe(1)
  await expect.poll(() => visibleRows(mine)).toEqual(['나:합정동 수선집 쉬는 날 도경한테 알아봐 달라고 해', '봇:도경한테 맡길게요.', '항목:도경·멈췄어요', '봇:도경 쪽은 멈췄어요.'])
  expect(await visibleRows(theirs)).toEqual(['기록:하람이 맡긴 일', '봇:멈췄어요.'])
  await expect.poll(async () => (await jobs(world.paths, sender!))[0]?.state, { timeout: 20_000 }).toBe('done')
  for (const page of [mine, theirs]) await expect(page.locator(NO_ERROR)).toHaveCount(0)
})

test('a stop word while a bot makes a file as its own work and is on a later question shows the one stop line and takes the live line away, and nothing follows', async () => {
  const world = await peerWorld('e2e-own-stop', ['누리'], { 누리: [
    [{ say: '배치도 파일 만들게요.' }, { tool: 'build', args: { what: '마을 텃밭 배치도' } }],
    [{ wait: 120_000 }],
    [{ wait: 120_000 }],
  ] })
  app = await world.launch()
  const bot = world.bots['누리']!
  const page = await say(app, bot, '마을 텃밭 배치도 파일로 만들어 줘')
  const parts = async () => (await jobs(world.paths, bot)).flatMap(job => (job.team?.members ?? []).map(m => `${job.state} ${m.state} ${m.ended}`))
  await expect.poll(parts, { timeout: 30_000 }).toEqual(['waiting working undefined'])
  await say(app, bot, '상추는 언제 심어?')
  const live = page.getByTestId('bots-typing')
  await expect(live).toBeVisible({ timeout: 10_000 })
  await expect.poll(() => parts()).toEqual(['waiting working undefined'])
  await say(app, bot, '멈춰')
  await expect(page.getByText('멈췄어요.', { exact: true })).toHaveCount(1, { timeout: 3_000 })
  await expect(live).toHaveCount(0, { timeout: 3_000 })
  await expect.poll(parts).toEqual(['stopped released stopped'])
  expect((await listTasks(world.paths)).map(task => task.state).filter(state => state !== 'stopped')).toEqual([])
  await expect.poll(() => visibleRows(page)).toEqual(['나:마을 텃밭 배치도 파일로 만들어 줘', '봇:배치도 파일 만들게요.', '나:상추는 언제 심어?', '나:멈춰', '봇:멈췄어요.'])
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})
