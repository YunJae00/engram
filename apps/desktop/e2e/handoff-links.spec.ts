import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { appendBotTurn, loadBots, type Bot } from 'core'
import { assign, handBack, NO_ERROR, peerWorld, room, say } from './peer-world.js'
import { listWindow, shownRoom } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

async function open(list: Page, bot: Bot): Promise<Locator> {
  await list.getByTestId(`list-row-${bot.id}`).locator('.list-row-main').click()
  return shownRoom(list, bot.id)
}

async function ask(list: Page, bot: Bot, text: string): Promise<Locator> {
  const pane = await open(list, bot)
  await pane.getByTestId('bots-input').fill(text)
  await pane.getByTestId('bots-input').press('Enter')
  return pane
}

const inView = (node: Locator) => node.evaluate(one => {
  const thread = one.closest('[data-testid=bots-thread]')!.getBoundingClientRect(), box = one.getBoundingClientRect()
  return box.top >= thread.top - 1 && box.bottom <= thread.bottom + 1
})

test('the marker and the sender label lead to each other by keyboard, each landing on its turn with the composer ready', async () => {
  const world = await peerWorld('e2e-handoff-keys', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '연남동 세탁소 문 닫는 날 찾기' })], [{ say: '도경이 찾아왔어요. 세탁소는 일요일에 쉬어요.' }]],
    도경: [[{ say: '세탁소 쉬는 날 볼게요.' }, handBack('연남 세탁소는 일요일에 쉬어요.', 'https://laundry.example/days')]],
  })
  const { 하람: sender, 도경: receiver } = world.bots
  for (let n = 0; n < 24; n++) await appendBotTurn(world.paths, receiver!.id, { role: n % 2 ? 'assistant' : 'user', text: `지난 메모 ${n + 1}번이에요.`, at: new Date(Date.UTC(2026, 11, 1, 9, n)).toISOString() })
  app = await world.launch()
  const list = await listWindow(app)
  const mine = await ask(list, sender!, '연남동 세탁소 언제 쉬는지 도경한테 알아봐 줘')
  const marker = mine.getByTestId('sent-marker')
  await expect(marker).toHaveAttribute('data-state', 'done', { timeout: 30_000 })
  await expect(mine.getByText('도경이 찾아왔어요. 세탁소는 일요일에 쉬어요.')).toBeVisible({ timeout: 30_000 })
  await marker.getByRole('button').focus()
  await list.keyboard.press('Enter')
  const theirs = await shownRoom(list, receiver!.id)
  const brief = theirs.locator('[data-turn^="brief:"]')
  await expect(brief).toHaveAttribute('data-motion', 'aimed')
  expect(await inView(brief)).toBe(true)
  await expect(theirs.getByTestId('bots-input')).toBeFocused()
  const label = theirs.getByRole('button', { name: '하람이 보냄' })
  await label.focus()
  await list.keyboard.press('Enter')
  const back = await shownRoom(list, sender!.id)
  const chip = back.getByTestId('sent-marker')
  await expect(chip).toHaveAttribute('data-motion', 'aimed')
  expect(await inView(chip)).toBe(true)
  await expect(back.locator(NO_ERROR)).toHaveCount(0)
})

test('work handed to a name not on the team makes that bot, whose room opens with the request from its sender and one unread', async () => {
  const world = await peerWorld('e2e-handoff-new', ['하람'], {
    하람: [[{ say: '솔이한테 맡길게요.' }, assign({ who: '솔이', brief: '성수동 수선집 찾기' })]],
    솔이: [[{ wait: 60_000 }, handBack('성수 수선집은 연무장길에 있어요.')]],
  })
  app = await world.launch()
  const list = await listWindow(app)
  const mine = await ask(list, world.bots['하람']!, '성수동 수선집 솔이더러 좀 살펴 달라고 해')
  await expect(mine.getByTestId('sent-marker')).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await loadBots(world.paths)).some(bot => bot.name === '솔이'), { timeout: 30_000 }).toBe(true)
  const made = (await loadBots(world.paths)).find(bot => bot.name === '솔이')!
  const row = list.getByTestId(`list-row-${made.id}`)
  await expect(row).toBeVisible()
  await expect(row.getByTestId('list-unread')).toHaveText('1')
  expect((await room(world.paths, made))[0]).toBe('하람>성수동 수선집 찾기')
  const theirs = await open(list, made)
  await expect(theirs.locator('.bubble-turn').first().getByTestId('sent-by')).toHaveText('하람이 보냄')
  await expect(theirs.locator('.bubble-msg.user.by-bot').first()).toHaveText('성수동 수선집 찾기')
})

test('work handed to a bot removed earlier brings it back with its earlier talk kept above the new request', async () => {
  const world = await peerWorld('e2e-handoff-back', ['하람', '누리'], {
    하람: [[{ say: '누리는 뺄게요.' }, { tool: 'team', args: { remove: ['누리'] } }], [{ say: '누리한테 맡길게요.' }, assign({ who: '누리', brief: '을지로 인쇄소 견적 찾기' })], [{ say: '누리가 찾아왔어요.' }]],
    누리: [[{ say: '인쇄소 볼게요.' }, handBack('을지로 인쇄소는 명함 백 장에 만 원이에요.')]],
  })
  const gone = world.bots['누리']!
  await appendBotTurn(world.paths, gone.id, { role: 'user', text: '지난달 전단지 몇 장 뽑았지?', at: '2026-11-20T03:00:00.000Z' })
  await appendBotTurn(world.paths, gone.id, { role: 'assistant', text: '오백 장 뽑았어요.', at: '2026-11-20T03:00:05.000Z' })
  app = await world.launch()
  const list = await listWindow(app)
  const mine = await ask(list, world.bots['하람']!, '누리는 이제 팀에서 빼줘')
  await expect(mine.getByText('누리는 뺄게요.')).toBeVisible({ timeout: 20_000 })
  await expect.poll(async () => (await loadBots(world.paths)).some(bot => bot.id === gone.id), { timeout: 20_000 }).toBe(false)
  await expect(list.getByTestId(`list-row-${gone.id}`)).toHaveCount(0)
  await mine.getByTestId('bots-input').fill('을지로 인쇄소 견적 누리한테 알아봐 달라고 해')
  await mine.getByTestId('bots-input').press('Enter')
  await expect(mine.getByTestId('sent-marker')).toHaveAttribute('data-state', 'done', { timeout: 30_000 })
  await expect.poll(async () => (await room(world.paths, gone)).slice(0, 4), { timeout: 30_000 }).toEqual(['나>지난달 전단지 몇 장 뽑았지?', '오백 장 뽑았어요.', '하람>을지로 인쇄소 견적 찾기', '을지로 인쇄소는 명함 백 장에 만 원이에요.'])
  const theirs = await open(list, gone)
  await expect(theirs.getByText('오백 장 뽑았어요.')).toBeVisible()
  await expect(theirs.locator('.bubble-msg.user.by-bot')).toHaveText('을지로 인쇄소 견적 찾기')
})

test('under reduced motion the chip changes its words from waiting to working to done with no animation or transition, and reads as one named button', async () => {
  const world = await peerWorld('e2e-handoff-still', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '망원시장 떡집 여는 시간 찾기' })], [{ say: '도경이 알려줬어요.' }]],
    도경: [[{ wait: 8000 }, { say: '택배는 오늘 와요.' }], [{ say: '떡집 볼게요.' }, { wait: 3000 }, handBack('망원 떡집은 아침 일곱 시에 열어요.')]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const list = await listWindow(app)
  await list.emulateMedia({ reducedMotion: 'reduce' })
  await say(app, receiver!, '택배 언제 와?')
  const mine = await ask(list, sender!, '망원시장 떡집 몇 시에 여는지 도경한테 물어봐')
  const marker = mine.getByTestId('sent-marker')
  const still = () => marker.evaluate(one => [...one.querySelectorAll('*'), one].every(node => { const style = getComputedStyle(node); return style.animationName === 'none' && style.transitionDuration.split(',').every(time => parseFloat(time) === 0) }))
  const words: string[] = []
  for (const [state, word] of [['queued', '차례 기다리는 중'], ['running', '진행 중'], ['done', '완료']] as const) {
    await expect(marker).toHaveAttribute('data-state', state, { timeout: 30_000 })
    await expect(marker.getByTestId('sent-status')).toHaveText(word)
    expect(await still()).toBe(true)
    words.push(await marker.getByTestId('sent-status').innerText())
  }
  expect(words).toEqual(['차례 기다리는 중', '진행 중', '완료'])
  expect(await mine.ariaSnapshot()).toContain('button "도경 대화 열기, 완료"')
})
