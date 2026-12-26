import { expect, test, type ElectronApplication } from '@playwright/test'
import { appendBotTurn } from 'core'
import { jobs, NO_ERROR, peerWorld, room } from './peer-world.js'
import { roomWindow } from './room-window.mjs'
import { closeTestApp } from './navigation.js'

let app: ElectronApplication | undefined
test.afterEach(async () => { await closeTestApp(app); app = undefined })

const HELLO = '안녕하세요, 누리예요.'
const ASK = '텃밭 당번 파일로 만들어 줘'
const ACK = '텃밭 당번 파일 만들게요.'
const RESULT = '텃밭 당번 파일을 다 만들었어요.'
const LOST = '텃밭 당번 파일은 다 못 만들었어요.'
const LIVE = '[data-testid=bots-typing]'
const save = { tool: 'file_create_copy', args: { name: '텃밭 당번.csv', content: '요일,당번\n월,하린\n화,도경\n' } }

async function cutOff(prefix: string) {
  const world = await peerWorld(prefix, ['누리'], {})
  const bot = world.bots['누리']!
  const build = `${bot.id}:build`
  await appendBotTurn(world.paths, bot.id, { role: 'assistant', text: HELLO, at: new Date(Date.now() - 60_000).toISOString() })
  app = await world.launch({ [build]: [[save, { wait: 120_000 }]], 누리: [[{ say: ACK }, { tool: 'build', args: { what: '텃밭 당번 표' } }]] })
  const page = await roomWindow(app, bot.id)
  await page.getByTestId('bots-input').fill(ASK)
  await page.getByTestId('bots-input').press('Enter')
  await expect(page.locator(LIVE)).toHaveText('누리 텃밭 당번.csv 저장하는 중')
  await expect.poll(async () => (await jobs(world.paths, bot))[0]?.team?.members[0]?.cards?.map(card => card.name)).toEqual(['텃밭 당번.csv'])
  await closeTestApp(app)
  return { world, bot, build }
}

test('a file the bot was making when the app closed is finished after it opens again, with one result and the file saved before in the same room', async () => {
  const { world, bot, build } = await cutOff('e2e-own-restart')
  app = await world.launch({ [build]: [[{ wait: 3_000 }, { say: '당번 표를 마저 확인했어요.' }]], 누리: [[], [{ say: RESULT }]] })
  const page = await roomWindow(app, bot.id)
  await expect(page.locator('.bubble-msg.assistant', { hasText: RESULT })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('answer-file').filter({ hasText: '텃밭 당번.csv' })).toHaveCount(1)
  await expect(page.locator(LIVE)).toHaveCount(0)
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
  await expect.poll(async () => (await jobs(world.paths, bot)).map(job => job.state)).toEqual(['done'])
  await expect.poll(() => room(world.paths, bot)).toEqual([HELLO, `나>${ASK}`, ACK, expect.stringContaining(RESULT)])
})

test('a file cut off by a second close is told as not finished in one sentence with the file it had saved, no error and nothing left working', async () => {
  const { world, bot, build } = await cutOff('e2e-own-restart-twice')
  app = await world.launch({ [build]: [[{ wait: 120_000 }]], 누리: [[]] })
  await expect.poll(async () => (await jobs(world.paths, bot))[0]?.team?.members.map(m => [m.state, m.attempts?.length]), { timeout: 60_000 }).toEqual([['working', 1]])
  await closeTestApp(app)
  app = await world.launch({ 누리: [[{ say: LOST }]] })
  const page = await roomWindow(app, bot.id)
  await expect(page.locator('.bubble-msg.assistant', { hasText: LOST })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('answer-file').filter({ hasText: '텃밭 당번.csv' })).toHaveCount(1)
  await expect(page.locator(LIVE)).toHaveCount(0)
  await expect(page.locator('.bubble-stop')).toHaveCount(0)
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
  await expect.poll(async () => (await jobs(world.paths, bot)).map(job => job.state)).toEqual(['done'])
  await expect.poll(() => room(world.paths, bot)).toEqual([HELLO, `나>${ASK}`, ACK, expect.stringContaining(LOST)])
})
