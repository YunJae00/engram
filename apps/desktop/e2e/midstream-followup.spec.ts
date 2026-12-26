import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { createBot, initVault, openItems, readBotTranscript, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NO_ERROR, peerWorld } from './peer-world.js'
import { roomWindow } from './room-window.mjs'

const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

test('a message sent mid-answer gets its own reply', async () => {
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, 'e2e-followup-'))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  const botId = (await createBot(paths, { name: 'Follow-up fixture' })).id
  const mock = await mkdtemp(join(tmp, 'e2e-followup-mock-'))
  await writeFile(join(mock, 'default.md'), 'Answer for {{task}}.')
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'e2e-followup-data-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_TEST_MOCK_GAP_MS: '300', ENGRAM_HIDDEN: '1' } })
  const page = await roomWindow(app, botId)
  const input = page.getByTestId('bots-input')
  const first = 'Count to five', second = 'What is 3 times 7'
  await input.fill(first); await input.press('Enter')
  await expect(page.locator('.bubble-stop')).toBeVisible()
  await input.fill(second); await input.press('Enter')
  await expect(page.locator('.bots-view .bubble-msg.user'), 'MIDSTREAM-FOLLOWUP said words shown at once').toHaveText([first, second])
  const replies = async () => (await readBotTranscript(paths, botId)).filter(turn => turn.role === 'assistant' && !turn.progress)
  await expect.poll(async () => (await replies()).length, { message: 'MIDSTREAM-FOLLOWUP one reply per message', timeout: 30_000 }).toBe(2)
  await expect(page.locator('.bubble-stop'), 'MIDSTREAM-FOLLOWUP settled').toHaveCount(0, { timeout: 15_000 })
  const users = (await readBotTranscript(paths, botId)).filter(turn => turn.role === 'user' && !turn.progress).map(turn => turn.text)
  expect(users, 'MIDSTREAM-FOLLOWUP user row once').toEqual([first, second])
  const view = page.locator('.bots-view')
  await expect(view.locator('.bubble-msg.user'), 'MIDSTREAM-FOLLOWUP user bubbles').toHaveText([first, second])
  const secondAnswer = `Answer for ${second}`
  await expect(view.locator('.bubble-msg.assistant', { hasText: secondAnswer }), 'MIDSTREAM-FOLLOWUP one separate reply').toHaveCount(1)
  const order = await view.locator('.bubble-msg').evaluateAll(nodes => nodes.map(node => ({ user: node.classList.contains('user'), text: node.textContent ?? '' })))
  const askedAt = order.findIndex(bubble => bubble.user && bubble.text.includes(second))
  const answeredAt = order.findIndex(bubble => !bubble.user && bubble.text.includes(secondAnswer))
  expect(answeredAt, `MIDSTREAM-FOLLOWUP reply after message: ${JSON.stringify(order)}`).toBeGreaterThan(askedAt)
  const firstBubbles = order.filter(bubble => !bubble.user && bubble.text.includes(`Answer for ${first}`))
  expect(firstBubbles.length, `MIDSTREAM-FOLLOWUP first answer shown: ${JSON.stringify(order)}`).toBeGreaterThan(0)
  for (const bubble of firstBubbles) expect(bubble.text, 'MIDSTREAM-FOLLOWUP not glued').not.toContain(secondAnswer)
  expect(order.map(bubble => bubble.user), `MIDSTREAM-FOLLOWUP each message above its own answer once it had a turn of its own, no host line: ${JSON.stringify(order)}`).toEqual([true, false, true, false])
  expect(order[1]!.text, 'MIDSTREAM-FOLLOWUP first answer first').toContain(`Answer for ${first}`)
  expect(answeredAt, 'MIDSTREAM-FOLLOWUP its answer last').toBe(3)
})

test('five messages typed in a burst while the bot makes a file, one with a double Enter, stay five bubbles in order, are all answered or taken into an answer, and the file comes once', async () => {
  const words = ['짐은 몇 상자쯤 나올까?', '냉장고도 넣어 줘', '사다리차 불러야 해?', '관리실에 말해야 하나?', '비 오면 어떡하지?']
  const ask = '이사 준비 목록 파일로 만들어 줘'
  const world = await peerWorld('e2e-burst', ['누리'], { 누리: [
    [{ say: '이사 준비 목록 만들게요.' }, { tool: 'build', args: { what: '이사 준비 목록' } }],
    [{ tool: 'file_create_copy', args: { name: '이사 목록.csv', content: '할 일\n상자 모으기\n' } }, { wait: 20_000 }, { say: '목록 만들었어요.' }],
    ...Array.from({ length: words.length + 1 }, (_, at) => [{ wait: 600 }, { say: `네, ${at + 1}번째로 답해요.` }]),
  ] })
  const bot = world.bots['누리']!
  app = await world.launch()
  const page = await roomWindow(app, bot.id)
  const input = page.getByTestId('bots-input'), mine = page.locator('.bubble-msg.user'), files = page.getByTestId('answer-file')
  await input.fill(ask); await input.press('Enter')
  await expect(page.getByTestId('bots-typing')).toHaveText('누리 이사 목록.csv 저장하는 중', { timeout: 20_000 })
  for (const [at, text] of words.entries()) {
    await input.fill(text)
    await input.press('Enter')
    if (at === 2) await input.press('Enter')
  }
  await expect(mine).toHaveText([ask, ...words])
  const kept = async () => (await readBotTranscript(world.paths, bot.id)).filter(turn => !turn.progress)
  await expect.poll(async () => (await kept()).filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual([ask, ...words])
  await expect.poll(async () => (await openItems(world.paths, bot.id)).length, { timeout: 15_000 }).toBe(0)
  await expect(page.getByTestId('inbox-note')).toHaveCount(0)
  await expect(files).toHaveCount(0)
  const replies = async () => (await kept()).filter(turn => turn.role === 'assistant').length
  await expect.poll(replies).toBeGreaterThan(1)
  await expect(files.filter({ hasText: '이사 목록.csv' })).toHaveCount(1, { timeout: 30_000 })
  await expect(page.getByTestId('bots-typing')).toHaveCount(0)
  await expect(mine).toHaveText([ask, ...words])
  await expect.poll(async () => (await kept()).filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual([ask, ...words])
  await expect.poll(() => replies()).toBeLessThanOrEqual(words.length + 2)
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})
