import { expect, test, type ElectronApplication } from '@playwright/test'
import { openItems } from 'core'
import { assign, handBack, jobs, NO_ERROR, peerWorld, room, say } from './peer-world.js'
import { dueNow } from './inbox-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

test('a request that was being worked on when the app closed shows once after it opens again, is finished, and gives the sender exactly one result', async () => {
  const world = await peerWorld('e2e-peer-restart', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '연남동 열쇠 가게 전화번호 찾기' })]],
    도경: [[{ say: '번호 찾아볼게요.' }, { wait: 120_000 }]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const mine = await say(app, sender!, '연남동 열쇠 가게 번호 도경한테 찾아 달라고 해')
  await expect(mine.getByTestId('sent-marker')).toHaveAttribute('data-state', 'running', { timeout: 30_000 })
  await expect.poll(async () => (await openItems(world.paths, receiver!.id)).map(item => `${item.kind}:${item.state}`), { timeout: 30_000 }).toEqual(['bot:claimed'])
  await app.close()
  app = await world.launch({ 하람: [[{ say: '도경이 번호를 찾아왔어요.' }], [{ say: '도경이 번호를 찾아왔어요.' }]], 도경: [[{ say: '이어서 찾을게요.' }, { wait: 2000 }, handBack('열쇠 가게 번호는 02-555-0100이에요.')]] })
  const list = await listWindow(app)
  const theirs = await roomWindow(app, receiver!.id)
  await expect(theirs.locator('.bubble-msg.user.by-bot')).toHaveCount(1)
  await expect(list.getByTestId(`list-row-${receiver!.id}`).locator('[data-working]')).toHaveCount(1, { timeout: 60_000 })
  await expect.poll(async () => (await room(world.paths, receiver!)).at(-1), { timeout: 90_000 }).toBe('열쇠 가게 번호는 02-555-0100이에요.')
  await expect.poll(async () => (await room(world.paths, sender!)).filter(line => line === '도경이 번호를 찾아왔어요.').length, { timeout: 60_000 }).toBe(1)
  await expect.poll(async () => (await openItems(world.paths)).length, { timeout: 30_000 }).toBe(0)
  await theirs.waitForTimeout(2_000)
  expect((await room(world.paths, sender!)).filter(line => line === '도경이 번호를 찾아왔어요.')).toHaveLength(1)
  expect((await room(world.paths, receiver!)).filter(line => line.startsWith('하람>'))).toHaveLength(1)
  expect((await jobs(world.paths, sender!))[0]).toMatchObject({ state: 'done' })
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('after the app is opened again a bot still answers a follow-up about work that was handed to it earlier', async () => {
  const world = await peerWorld('e2e-peer-later', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '서교동 인쇄소 명함 가격 알아보기' })], [{ say: '도경이 가격을 알아왔어요.' }]],
    도경: [[{ say: '가격 알아볼게요.' }, handBack('명함 100장에 12,000원이에요.')]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const mine = await say(app, sender!, '서교동 인쇄소 명함 가격 도경한테 알아봐 달라고 해')
  await expect(mine.getByText('도경이 가격을 알아왔어요.')).toBeVisible({ timeout: 45_000 })
  await app.close()
  app = await world.launch({ 도경: [[{ say: '아까 그 인쇄소는 100장에 12,000원이었어요.' }]] })
  const theirs = await say(app, receiver!, '아까 그 가격 다시 알려 줘')
  await expect(theirs.getByText('아까 그 인쇄소는 100장에 12,000원이었어요.')).toBeVisible({ timeout: 60_000 })
  await expect.poll(() => room(world.paths, receiver!), { timeout: 30_000 }).toEqual(['하람>서교동 인쇄소 명함 가격 알아보기', '명함 100장에 12,000원이에요.', '나>아까 그 가격 다시 알려 줘', '아까 그 인쇄소는 100장에 12,000원이었어요.'])
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('the person writing to a bot that works another bot\'s request is answered right after it, before a schedule that was already waiting', async () => {
  const world = await peerWorld('e2e-peer-first', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '상수동 우체국 마감 시간 찾기' })], [{ say: '도경이 시간을 찾아왔어요.' }]],
    도경: [[{ say: '마감 시간 볼게요.' }, { wait: 8000 }, handBack('우체국은 저녁 6시에 마감해요.')], [{ say: '네, 그건 서랍 둘째 칸에 있어요.' }], [{ say: '화분에 물 줄 시간이에요.' }]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const mine = await say(app, sender!, '상수동 우체국 마감 시간 도경한테 물어봐 줘')
  await expect(mine.getByTestId('sent-marker')).toHaveAttribute('data-state', 'running', { timeout: 30_000 })
  await dueNow(world.paths, receiver!.id, '물 주기', '화분 물 주기')
  await expect.poll(async () => (await openItems(world.paths, receiver!.id)).filter(item => item.kind === 'scheduled').length, { timeout: 20_000 }).toBe(1)
  const theirs = await say(app, receiver!, '잠깐, 가위 어디 뒀더라?')
  await expect(theirs.getByTestId('inbox-note')).toHaveText('앞 일 끝나는 대로 읽을게요')
  await expect.poll(async () => (await room(world.paths, receiver!)).filter(line => !line.startsWith('하람>')), { timeout: 90_000 }).toEqual(['우체국은 저녁 6시에 마감해요.', '나>잠깐, 가위 어디 뒀더라?', '네, 그건 서랍 둘째 칸에 있어요.', '나>화분 물 주기', '화분에 물 줄 시간이에요.'])
  await expect(mine.getByText('도경이 시간을 찾아왔어요.')).toBeVisible({ timeout: 30_000 })
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})
