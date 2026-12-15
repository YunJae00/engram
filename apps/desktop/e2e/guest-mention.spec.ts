import { expect, test, type ElectronApplication } from '@playwright/test'
import { openItems } from 'core'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NO_ERROR, peerWorld, room, say } from './peer-world.js'
import { roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const startedLanes = async (userData: string): Promise<string[]> => (await readFile(join(userData, 'logs', 'engram-main.log'), 'utf8').catch(() => '')).split('\n').filter(line => line.includes('chat-phase') && line.includes('"phase":"started"')).map(line => /"channel":"([^"]+)"/.exec(line)?.[1] ?? '')

test('a bot named in another bot\'s room answers there under its own name and face, and the room\'s own bot writes nothing for that message', async () => {
  const world = await peerWorld('e2e-guest-named', ['하람', '도경'], {
    하람: [[{ say: '이 말은 나오면 안 돼요.' }]],
    도경: [[{ say: '망원 철물점은 아침 아홉 시에 열어요.' }]],
  })
  app = await world.launch()
  const { 하람: host, 도경: guest } = world.bots
  const page = await say(app, host!, '@도경 망원 철물점 몇 시에 열어?')
  const reply = page.locator('.bubble-msg', { hasText: '망원 철물점은 아침 아홉 시에 열어요.' })
  await expect(reply).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('bubble-speaker')).toContainText('도경')
  await expect.poll(() => room(world.paths, host!), { timeout: 20_000 }).toEqual(['나>@도경 망원 철물점 몇 시에 열어?', '망원 철물점은 아침 아홉 시에 열어요.'])
  expect(await room(world.paths, guest!)).toEqual([])
  await expect(page.getByText('이 말은 나오면 안 돼요.')).toHaveCount(0)
  const lanes = await startedLanes(world.userData)
  expect(lanes).toContain(`bot-${guest!.id}`)
  expect(lanes.filter(lane => lane.includes('@'))).toEqual([])
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})

test('a busy bot named in another room is said to answer after its work, nothing errors, and its answer lands in that room once the work is done', async () => {
  const world = await peerWorld('e2e-guest-busy', ['하람', '도경'], {
    도경: [[{ say: '회의록 찾아볼게요.' }, { wait: 9000 }, { say: '회의록은 공유 폴더에 있어요.' }], [{ say: '수선집은 월요일에 쉬어요.' }]],
  })
  app = await world.launch()
  const { 하람: host, 도경: guest } = world.bots
  const theirs = await say(app, guest!, '어제 회의록 어디 있지?')
  await expect(theirs.locator('.bubble-stop')).toBeVisible({ timeout: 20_000 })
  const page = await roomWindow(app, host!.id)
  const input = page.getByTestId('bots-input')
  await input.fill('@도경 수선집 쉬는 날 알아?')
  await expect(page.getByTestId('mention-busy')).toHaveText('도경은 하던 일이 끝나는 대로 답해요.')
  await input.press('Enter')
  await expect.poll(async () => (await openItems(world.paths, guest!.id)).map(item => `${item.state}:${item.room ?? ''}`), { timeout: 10_000 }).toEqual(['claimed:', `queued:${host!.id}`])
  await expect(page.getByText('수선집은 월요일에 쉬어요.')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => room(world.paths, guest!), { timeout: 20_000 }).toEqual(['나>어제 회의록 어디 있지?', '회의록 찾아볼게요.회의록은 공유 폴더에 있어요.'])
  expect(await room(world.paths, host!)).toEqual(['나>@도경 수선집 쉬는 날 알아?', '수선집은 월요일에 쉬어요.'])
  for (const one of [page, theirs]) await expect(one.locator(NO_ERROR)).toHaveCount(0)
})

test('a stop word while a named bot answers in the room ends it with one stop line and nothing more arrives', async () => {
  const world = await peerWorld('e2e-guest-stop', ['하람', '도경', '은솔'], {
    도경: [[{ say: '시장 가격 볼게요.' }, { wait: 120_000 }, { say: '이 말은 나오면 안 돼요.' }]],
    은솔: [[{ say: '은솔도 나오면 안 돼요.' }]],
  })
  app = await world.launch()
  const { 하람: host } = world.bots
  const page = await say(app, host!, '@도경 @은솔 망원시장 사과 값 알아봐')
  await expect(page.getByText('시장 가격 볼게요.')).toBeVisible({ timeout: 20_000 })
  const input = page.getByTestId('bots-input')
  await input.fill('멈춰')
  const asked = Date.now()
  await input.press('Enter')
  await expect(page.getByText('멈췄어요.', { exact: true })).toHaveCount(1, { timeout: 3_000 })
  expect(Date.now() - asked).toBeLessThan(3_000)
  await expect.poll(() => openItems(world.paths), { timeout: 5_000 }).toEqual([])
  await page.waitForTimeout(1_500)
  await expect(page.getByText('이 말은 나오면 안 돼요.')).toHaveCount(0)
  await expect(page.getByText('은솔도 나오면 안 돼요.')).toHaveCount(0)
  expect((await room(world.paths, host!)).filter(line => line === '멈췄어요.')).toHaveLength(1)
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})
