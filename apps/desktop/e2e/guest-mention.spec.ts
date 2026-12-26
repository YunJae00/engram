import { expect, test, type ElectronApplication } from '@playwright/test'
import { openItems } from 'core'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assign, handBack, NO_ERROR, peerWorld, room, say, visibleRows } from './peer-world.js'
import { roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const startedLanes = async (userData: string): Promise<string[]> => (await readFile(join(userData, 'logs', 'engram-main.log'), 'utf8').catch(() => '')).split('\n').filter(line => line.includes('chat-phase') && line.includes('"phase":"started"')).map(line => /"channel":"([^"]+)"/.exec(line)?.[1] ?? '')

test('a bot named with @ in another bot\'s 1:1 room is handed the work by that room\'s bot, and the person sees only this room: one first line and one result, with no card', async () => {
  const world = await peerWorld('e2e-guest-named', ['하람', '도경'], {
    하람: [[{ say: '도경한테 물어볼게요.' }, assign({ who: '도경', brief: '망원 철물점 여는 시각 찾기' })], [{ say: '도경이 알아왔어요. 아침 아홉 시에 열어요.' }]],
    도경: [[{ say: '철물점 볼게요.' }, handBack('망원 철물점은 아침 아홉 시에 열어요.', 'https://shop.example/mangwon')]],
  })
  app = await world.launch()
  const { 하람: host, 도경: named } = world.bots
  const page = await say(app, host!, '@도경 망원 철물점 몇 시에 열어?')
  await expect.poll(() => visibleRows(page), { timeout: 30_000 }).toEqual(['나:@도경 망원 철물점 몇 시에 열어?', '봇:도경한테 물어볼게요.', '봇:도경이 알아왔어요. 아침 아홉 시에 열어요.'])
  await expect(page.getByTestId('job-card')).toHaveCount(0)
  await expect(page.getByTestId('bubble-speaker')).toHaveText(['하람'])
  await expect.poll(() => room(world.paths, host!), { timeout: 20_000 }).toEqual(['나>@도경 망원 철물점 몇 시에 열어?', '도경한테 물어볼게요.', '→도경', '도경이 알아왔어요. 아침 아홉 시에 열어요.'])
  await expect.poll(() => room(world.paths, named!)).toEqual(['하람>망원 철물점 여는 시각 찾기'])
  await expect(page.getByText('철물점 볼게요.')).toHaveCount(0)
  const lanes = await startedLanes(world.userData)
  expect(lanes).toContain(`bot-${host!.id}`)
  expect(lanes).toContain(`bot-${named!.id}`)
  expect(lanes.filter(lane => lane.includes('@'))).toEqual([])
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})

test('a busy bot named in another 1:1 room gets the work in its inbox after what it is doing, nothing errors, and the result lands in the room it was asked in', async () => {
  const world = await peerWorld('e2e-guest-busy', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '수선집 쉬는 날 찾기' })], [{ say: '도경이 알려줬어요. 수선집은 월요일에 쉬어요.' }]],
    도경: [[{ say: '회의록 찾아볼게요.' }, { wait: 9000 }, { say: '회의록은 공유 폴더에 있어요.' }], [{ say: '쉬는 날 볼게요.' }, handBack('수선집은 월요일에 쉬어요.')]],
  })
  app = await world.launch()
  const { 하람: host, 도경: named } = world.bots
  const theirs = await say(app, named!, '어제 회의록 어디 있지?')
  await expect(theirs.locator('.bubble-stop')).toBeVisible({ timeout: 20_000 })
  const page = await roomWindow(app, host!.id)
  const input = page.getByTestId('bots-input')
  await input.fill('@도경 수선집 쉬는 날 알아?')
  await expect(page.getByTestId('mention-busy')).toHaveText('도경은 하던 일이 끝나는 대로 답해요.')
  await input.press('Enter')
  await expect.poll(async () => (await openItems(world.paths, named!.id)).map(item => `${item.kind}:${item.state}`), { timeout: 10_000 }).toEqual(['user:claimed', 'bot:queued'])
  await expect.poll(() => visibleRows(page), { timeout: 45_000 }).toEqual(['나:@도경 수선집 쉬는 날 알아?', '봇:도경한테 맡길게요.', '봇:도경이 알려줬어요. 수선집은 월요일에 쉬어요.'])
  await expect.poll(() => room(world.paths, named!), { timeout: 20_000 }).toEqual(['나>어제 회의록 어디 있지?', '하람>수선집 쉬는 날 찾기', '회의록 찾아볼게요.회의록은 공유 폴더에 있어요.'])
  await expect.poll(() => room(world.paths, host!), { timeout: 20_000 }).toEqual(['나>@도경 수선집 쉬는 날 알아?', '도경한테 맡길게요.', '→도경', '도경이 알려줬어요. 수선집은 월요일에 쉬어요.'])
  for (const one of [page, theirs]) await expect(one.locator(NO_ERROR)).toHaveCount(0)
})

test('a stop word while two bots named in a 1:1 room work ends both with one stop line and nothing more arrives', async () => {
  const world = await peerWorld('e2e-guest-stop', ['하람', '도경', '은솔'], {
    하람: [[{ say: '도경, 은솔한테 나눠 맡길게요.' }, assign({ who: '도경', brief: '망원시장 사과 값 보기' }, { who: '은솔', brief: '망원시장 배 값 보기' })], [{ say: '이 결과는 나오면 안 돼요.' }]],
    도경: [[{ say: '시장 가격 볼게요.' }, { wait: 120_000 }, { say: '이 말은 나오면 안 돼요.' }]],
    은솔: [[{ say: '배 값 볼게요.' }, { wait: 120_000 }, { say: '은솔도 나오면 안 돼요.' }]],
  })
  app = await world.launch()
  const { 하람: host } = world.bots
  const page = await say(app, host!, '@도경 @은솔 망원시장 사과랑 배 값 알아봐')
  await expect(page.getByTestId('bots-typing')).toHaveText('도경, 은솔 작업 중', { timeout: 30_000 })
  expect(await visibleRows(page)).toEqual(['나:@도경 @은솔 망원시장 사과랑 배 값 알아봐', '봇:도경, 은솔한테 나눠 맡길게요.'])
  const input = page.getByTestId('bots-input')
  await input.fill('멈춰')
  const asked = Date.now()
  await input.press('Enter')
  await expect(page.getByText('멈췄어요.', { exact: true })).toHaveCount(1, { timeout: 3_000 })
  expect(Date.now() - asked).toBeLessThan(3_000)
  await expect.poll(() => openItems(world.paths), { timeout: 5_000 }).toEqual([])
  await page.waitForTimeout(1_500)
  expect(await visibleRows(page)).toEqual(['나:@도경 @은솔 망원시장 사과랑 배 값 알아봐', '봇:도경, 은솔한테 나눠 맡길게요.', '나:멈춰', '봇:멈췄어요.'])
  await expect(page.getByTestId('bots-typing')).toHaveCount(0)
  for (const gone of ['이 말은 나오면 안 돼요.', '은솔도 나오면 안 돼요.', '이 결과는 나오면 안 돼요.']) await expect(page.getByText(gone)).toHaveCount(0)
  await expect.poll(async () => (await room(world.paths, host!)).filter(line => line === '멈췄어요.'), { timeout: 20_000 }).toHaveLength(1)
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})
