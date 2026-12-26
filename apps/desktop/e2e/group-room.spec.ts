import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { changeRooms, newRoom, openItems, readBotTranscript, readRooms, type Bot, type VaultPaths } from 'core'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assign, handBack, NO_ERROR, peerWorld, room, say, visibleRows, type Step } from './peer-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const seedGroup = async (paths: VaultPaths, members: readonly Bot[]): Promise<string> => {
  const made = await changeRooms(paths, (rooms, bots) => { const one = newRoom(members.map(bot => bot.id), bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  return made.value.id
}
const lines = async (paths: VaultPaths, id: string): Promise<string[]> => (await readBotTranscript(paths, id)).filter(turn => !turn.progress).map(turn => turn.sent ? `→${turn.sent.to?.name ?? ''}` : turn.event ? `·${turn.event.kind}` : `${turn.role === 'user' ? '나' : turn.by?.name ?? ''}>${turn.text}`)
async function send(page: Page, text: string): Promise<void> {
  const input = page.getByTestId('bots-input')
  await input.fill(text)
  await input.press('Enter')
}

test('a group made by chat in the first bot\'s room shows under the group section with its generated name, and opening it shows the room', async () => {
  const world = await peerWorld('e2e-group-chat', ['미르', '가람', '나린', '다솜'], {
    미르: [[{ say: '가람, 나린, 다솜이랑 방 만들었어요.' }, { tool: 'room', args: { create: ['가람', '나린', '다솜'] } }]],
  })
  app = await world.launch()
  await say(app, world.bots['미르']!, '가람이랑 나린이랑 다솜이랑 방 하나 만들어줘')
  const list = await listWindow(app)
  const section = list.getByTestId('list-section-group')
  await expect(section).toBeVisible({ timeout: 30_000 })
  await expect(section.locator('.list-section-head')).toHaveText('그룹방')
  const id = (await readRooms(world.paths))[0]!.id
  await expect(section.getByTestId(`list-row-${id}`)).toContainText('가람, 나린, 다솜')
  await expect(section.getByTestId('list-stack').locator('> *')).toHaveCount(3)
  const page = await roomWindow(app, id)
  await expect(page.getByTestId('room-view')).toHaveAttribute('data-kind', 'group')
  await expect(page.getByTestId('group-empty')).toHaveText('가람, 나린, 다솜이 함께 있는 방이에요. @로 부르면 그 팀원이 답해요.')
  await expect(page.getByTestId('member-strip').getByRole('button')).toHaveCount(3)
  const coats = (stack: Locator) => stack.locator('> .avatar').evaluateAll(nodes => nodes.map(node => [node.getAttribute('data-hue'), getComputedStyle(node).boxShadow]))
  const rowStack = section.getByTestId('list-stack'), headStack = page.getByTestId('room-head').getByTestId('list-stack')
  await expect(headStack.locator('> .avatar')).toHaveCount(3)
  const drawn = await coats(rowStack), head = await coats(headStack)
  expect(head.map(([hue]) => hue)).toEqual(drawn.map(([hue]) => hue))
  const behind = (stack: Locator, host: string) => stack.evaluate((node, at) => getComputedStyle(node.closest(at)!).backgroundColor, host)
  expect(drawn.map(([, ring]) => ring)).toEqual(Array(3).fill(`${await behind(rowStack, '.list-window')} 0px 0px 0px 1.5px`))
  expect(head.map(([, ring]) => ring)).toEqual(Array(3).fill(`${await behind(headStack, '.room-chip')} 0px 0px 0px 1.5px`))
  expect(new Set(drawn.map(([hue]) => hue)).size).toBe(3)
})

test('two named members answer one after another under their own names, and with no mention only the member who spoke last answers', async () => {
  const world = await peerWorld('e2e-group-round', ['미르', '가람', '나린', '다솜'], {
    가람: [[{ say: '가람은 나오면 안 돼요.' }]],
    나린: [[{ wait: 1500 }, { say: '나린이에요, 저는 일곱 시 차 탈게요.' }], [{ say: '나린은 또 나오면 안 돼요.' }]],
    다솜: [[{ say: '다솜이에요, 저는 여덟 시요.' }], [{ say: '다솜이 또 답해요: 우산 챙기세요.' }]],
  })
  const { 가람: first, 나린: second, 다솜: third } = world.bots
  const id = await seedGroup(world.paths, [first!, second!, third!])
  app = await world.launch()
  const page = await roomWindow(app, id)
  await send(page, '@나린 @다솜 내일 몇 시 차 타?')
  await expect(page.getByText('다솜이에요, 저는 여덟 시요.')).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await lines(world.paths, id)).slice(1), { timeout: 20_000 }).toEqual(['나린>나린이에요, 저는 일곱 시 차 탈게요.', '다솜>다솜이에요, 저는 여덟 시요.'])
  await expect(page.getByTestId('bubble-speaker')).toHaveText(['나린', '다솜'])
  expect(await visibleRows(page)).toEqual(['나:@나린 @다솜 내일 몇 시 차 타?', '봇:나린이에요, 저는 일곱 시 차 탈게요.', '봇:다솜이에요, 저는 여덟 시요.'])
  await send(page, '비 온대?')
  await expect(page.getByText('다솜이 또 답해요: 우산 챙기세요.')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  await expect.poll(async () => (await lines(world.paths, id)).slice(-2), { timeout: 20_000 }).toEqual(['나>비 온대?', '다솜>다솜이 또 답해요: 우산 챙기세요.'])
  expect((await readBotTranscript(world.paths, first!.id))).toEqual([])
  for (const gone of ['가람은 나오면 안 돼요.', '나린은 또 나오면 안 돼요.']) await expect(page.getByText(gone)).toHaveCount(0)
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})

test('in a new group where every member passes on a message that names nobody, exactly one bot answers, the first member', async () => {
  const world = await peerWorld('e2e-group-first', ['미르', '가람', '나린', '다솜'], {
    가람: [[{ tool: 'pass' }], [{ say: '가람이 먼저 답해요.' }]],
    나린: [[{ tool: 'pass' }], [{ say: '나린은 나오면 안 돼요.' }]],
    다솜: [[{ tool: 'pass' }], [{ say: '다솜은 나오면 안 돼요.' }]],
  })
  const id = await seedGroup(world.paths, [world.bots['가람']!, world.bots['나린']!, world.bots['다솜']!])
  app = await world.launch()
  const page = await roomWindow(app, id)
  await send(page, '다들 출근했어?')
  await expect(page.getByText('가람이 먼저 답해요.')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(2_000)
  await expect.poll(() => lines(world.paths, id), { timeout: 20_000 }).toEqual(['나>다들 출근했어?', '가람>가람이 먼저 답해요.'])
})

test('a mentioned bot busy in its own room is passed: the other answers first and the busy one\'s reply lands in the group later', async () => {
  const world = await peerWorld('e2e-group-busy', ['미르', '가람', '나린'], {
    가람: [[{ say: '보고서 볼게요.' }, { wait: 9000 }, { say: '보고서 다 봤어요.' }], [{ say: '가람: 회의는 세 시예요.' }]],
    나린: [[{ say: '나린: 회의실은 2층이에요.' }]],
  })
  const id = await seedGroup(world.paths, [world.bots['가람']!, world.bots['나린']!])
  app = await world.launch()
  const theirs = await say(app, world.bots['가람']!, '보고서 검토해줘')
  await expect(theirs.locator('.bubble-stop')).toBeVisible({ timeout: 20_000 })
  const page = await roomWindow(app, id)
  await send(page, '@가람 @나린 회의 언제 어디야?')
  await expect(page.getByText('나린: 회의실은 2층이에요.')).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => lines(world.paths, id)).toEqual(['나>@가람 @나린 회의 언제 어디야?', '나린>나린: 회의실은 2층이에요.'])
  await expect(page.getByText('가람: 회의는 세 시예요.')).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await lines(world.paths, id)).at(-1)).toBe('가람>가람: 회의는 세 시예요.')
  for (const one of [page, theirs]) await expect(one.locator(NO_ERROR)).toHaveCount(0)
})

test('a member asked in the group to hand work over shows no card there and no bubble about what it is going to do, the receiver\'s own room keeps one request line with what it handed back, and the result comes back into the group', async () => {
  const world = await peerWorld('e2e-group-handoff', ['미르', '가람', '나린', '라온'], {
    가람: [[{ say: '라온한테 맡길게요.' }, assign({ who: '라온', brief: '동네 꽃집 여는 시간 찾기' })], [{ say: '라온이 찾아왔어요. 꽃집은 아홉 시에 열어요.' }]],
    라온: [[{ say: '꽃집 볼게요.' }, handBack('동네 꽃집은 아홉 시에 열어요.')]],
  })
  const id = await seedGroup(world.paths, [world.bots['가람']!, world.bots['나린']!])
  app = await world.launch()
  const page = await roomWindow(app, id)
  await send(page, '@가람 꽃집 여는 시각은 라온이 맡아 줘')
  await expect(page.getByText('라온이 찾아왔어요. 꽃집은 아홉 시에 열어요.')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => visibleRows(page), { timeout: 20_000 }).toEqual(['나:@가람 꽃집 여는 시각은 라온이 맡아 줘', '봇:라온이 찾아왔어요. 꽃집은 아홉 시에 열어요.'])
  await expect(page.getByTestId('job-card')).toHaveCount(0)
  await expect.poll(() => room(world.paths, world.bots['라온']!)).toEqual(['가람>동네 꽃집 여는 시간 찾기'])
  await expect.poll(() => lines(world.paths, id), { timeout: 20_000 }).toEqual(['나>@가람 꽃집 여는 시각은 라온이 맡아 줘', '→라온', '가람>라온이 찾아왔어요. 꽃집은 아홉 시에 열어요.'])
  expect(await readBotTranscript(world.paths, world.bots['가람']!.id)).toEqual([])
  const theirs = await roomWindow(app, world.bots['라온']!.id)
  await expect.poll(() => visibleRows(theirs)).toEqual(['기록:가람이 맡긴 일', '봇:동네 꽃집은 아홉 시에 열어요.'])
})

test('a stop word during a round of three ends it with one stop line and nothing more arrives', async () => {
  const world = await peerWorld('e2e-group-stop', ['미르', '가람', '나린', '다솜'], {
    가람: [[{ say: '일정 볼게요.' }, { wait: 120_000 }, { say: '가람은 나오면 안 돼요.' }]],
    나린: [[{ say: '나린은 나오면 안 돼요.' }]],
    다솜: [[{ say: '다솜은 나오면 안 돼요.' }]],
  })
  const id = await seedGroup(world.paths, [world.bots['가람']!, world.bots['나린']!, world.bots['다솜']!])
  app = await world.launch()
  const page = await roomWindow(app, id)
  await send(page, '@가람 @나린 @다솜 다음 주 일정 말해줘')
  await expect(page.getByTestId('bots-typing')).toHaveText('가람 입력 중', { timeout: 20_000 })
  await expect(page.getByText('일정 볼게요.')).toHaveCount(0)
  await expect(page.getByTestId('room-next')).toHaveText('다음: 나린, 다솜')
  await send(page, '멈춰')
  await expect(page.getByText('멈췄어요.', { exact: true })).toHaveCount(1, { timeout: 3_000 })
  await expect.poll(() => openItems(world.paths), { timeout: 5_000 }).toEqual([])
  await page.waitForTimeout(1_500)
  for (const gone of ['가람은 나오면 안 돼요.', '나린은 나오면 안 돼요.', '다솜은 나오면 안 돼요.']) await expect(page.getByText(gone)).toHaveCount(0)
  await expect.poll(async () => (await lines(world.paths, id)).filter(line => line === '>멈췄어요.'), { timeout: 20_000 }).toHaveLength(1)
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})

test('a group with history keeps every message in the same order after a restart', async () => {
  const world = await peerWorld('e2e-group-restart', ['미르', '가람', '나린'], {
    가람: [[{ say: '가람: 첫 번째 답이에요.' }], [{ say: '가람: 세 번째 답이에요.' }]],
    나린: [[{ say: '나린: 두 번째 답이에요.' }]],
  })
  const id = await seedGroup(world.paths, [world.bots['가람']!, world.bots['나린']!])
  app = await world.launch()
  let page = await roomWindow(app, id)
  await send(page, '첫 질문이에요')
  await expect(page.getByText('가람: 첫 번째 답이에요.')).toBeVisible({ timeout: 20_000 })
  await send(page, '@나린 두 번째 질문')
  await expect(page.getByText('나린: 두 번째 답이에요.')).toBeVisible({ timeout: 20_000 })
  await send(page, '@가람 세 번째 질문')
  await expect(page.getByText('가람: 세 번째 답이에요.')).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => lines(world.paths, id), { timeout: 20_000 }).toEqual(['나>첫 질문이에요', '가람>가람: 첫 번째 답이에요.', '나>@나린 두 번째 질문', '나린>나린: 두 번째 답이에요.', '나>@가람 세 번째 질문', '가람>가람: 세 번째 답이에요.'])
  await expect.poll(() => openItems(world.paths), { timeout: 20_000 }).toEqual([])
  const before = await lines(world.paths, id)
  await app.close()
  app = await world.launch({})
  page = await roomWindow(app, id)
  await expect(page.locator('.bubble-msg')).toHaveText(['첫 질문이에요', '가람: 첫 번째 답이에요.', '두 번째 질문', '나린: 두 번째 답이에요.', '세 번째 질문', '가람: 세 번째 답이에요.'].map(text => new RegExp(text.replace(/[.?]/g, '\\$&'))), { timeout: 20_000 })
  await expect.poll(() => lines(world.paths, id)).toEqual(before)
})

test('a member makes a file in the group while another member answers: its live line stays, its card waits in its own room while the group says so, and its one result with the file lands in the group under its name', async () => {
  const outside = 'e2e-group-own-list.txt'
  const turns = { 가람: [] as Step[][], 나린: [[{ say: '나린: 텐트는 제가 챙길게요.' }]] }
  const world = await peerWorld('e2e-group-own', ['미르', '가람', '나린'], turns)
  const path = join(world.userData, outside)
  await writeFile(path, '텐트, 버너, 코펠')
  turns.가람.push(
    [{ say: '준비물 표 만들게요.' }, { tool: 'build', args: { what: '캠핑 준비물 표' } }],
    [{ tool: 'file_create_copy', args: { name: '준비물.csv', content: '물건,담당\n텐트,나린\n' } }, { wait: 10_000 }, { tool: 'file_read', args: { path } }, { say: '표 만들었어요.' }],
    [{ say: '캠핑 준비물 표 만들었어요.' }],
  )
  const [maker, other] = [world.bots['가람']!, world.bots['나린']!]
  const id = await seedGroup(world.paths, [maker, other])
  app = await world.launch(turns)
  const page = await roomWindow(app, id)
  await send(page, '@가람 캠핑 준비물 표로 만들어 줘')
  const line = page.getByTestId('activity-label')
  await expect(line).toHaveText('준비물.csv 저장하는 중', { timeout: 20_000 })
  await send(page, '@나린 텐트는 누가 챙겨?')
  await expect(page.locator('.bubble-msg.assistant', { hasText: '나린: 텐트는 제가 챙길게요.' })).toBeVisible({ timeout: 5_000 })
  await expect(line).toHaveText('준비물.csv 저장하는 중')
  await expect(page.getByTestId('room-waiting')).toHaveCount(0)
  const theirs = await roomWindow(app, maker.id)
  await expect(theirs.locator('.chat-approval')).toContainText(outside, { timeout: 20_000 })
  await expect(page.getByTestId('room-waiting')).toContainText('가람')
  await expect(page.locator('.chat-approval')).toHaveCount(0)
  await expect(page.locator('.bubble-msg.assistant', { hasText: '캠핑 준비물 표 만들었어요.' })).toHaveCount(0)
  await theirs.locator('.chat-approval button.primary').click()
  await expect(page.locator('.bubble-msg.assistant', { hasText: '캠핑 준비물 표 만들었어요.' })).toHaveCount(1, { timeout: 20_000 })
  await expect(page.getByTestId('answer-file').filter({ hasText: '준비물.csv' })).toBeVisible()
  await expect(page.getByTestId('room-waiting')).toHaveCount(0)
  await expect(line).toHaveCount(0)
  await expect.poll(() => lines(world.paths, id)).toEqual(['나>@가람 캠핑 준비물 표로 만들어 줘', '나>@나린 텐트는 누가 챙겨?', '나린>나린: 텐트는 제가 챙길게요.', expect.stringMatching(/^가람>캠핑 준비물 표 만들었어요\./)])
  await expect.poll(async () => (await readBotTranscript(world.paths, maker.id)).map(turn => turn.card?.fate)).toEqual(['approved'])
  expect(await readBotTranscript(world.paths, other.id)).toEqual([])
  for (const one of [page, theirs]) await expect(one.locator(NO_ERROR)).toHaveCount(0)
})
