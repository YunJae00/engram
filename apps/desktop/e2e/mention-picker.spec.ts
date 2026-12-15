import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { changeRooms, loadBots, newRoom, readBotTranscript, readRooms } from 'core'
import { peerWorld, say } from './peer-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const NAMES = ['미르', '서연', '가람', '나린', '도윤']
async function groupOf(prefix: string, turns: Parameters<typeof peerWorld>[2]) {
  const world = await peerWorld(prefix, NAMES, turns)
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom(['서연', '가람', '나린'].map(name => world.bots[name]!.id), bots); rooms.push(one); return one })
  return { world, id: made.ok ? made.value.id : '' }
}
const options = (page: Page) => page.getByTestId('mention-option')
const ENGLISH_RUN = /\b[A-Za-z]+(?:\s+[A-Za-z]+){3,}\b/

test('in a group the picker lists the room first, moves with wrap, Tab puts the name in with the caret after the space, and Esc closes it without stopping the turn that runs', async () => {
  const { world, id } = await groupOf('e2e-mention-keys', { 가람: [[{ say: '가람이 길게 볼게요.' }, { wait: 8000 }, { say: '가람 끝났어요.' }]] })
  app = await world.launch()
  const page = await roomWindow(app, id)
  const input = page.getByTestId('bots-input')
  await input.fill('@가람 오늘 업무 목록 묶어줘')
  await input.press('Enter')
  await expect(page.getByText('가람이 길게 볼게요.')).toBeVisible({ timeout: 20_000 })
  await input.fill('')
  await input.pressSequentially('@')
  await expect(page.getByTestId('mention-head').first()).toHaveText('이 방')
  await expect(options(page)).toHaveText([/모두/, /서연/, /가람/, /나린/, /Openus/, /미르/, /도윤/])
  await expect(options(page).nth(0)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowUp')
  await expect(options(page).last()).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(options(page).nth(1)).toHaveAttribute('aria-selected', 'true')
  expect(await input.getAttribute('aria-activedescendant')).toBe(await options(page).nth(1).getAttribute('id'))
  await page.keyboard.press('Tab')
  await expect(input).toHaveValue('@서연 ')
  expect(await input.evaluate(node => (node as HTMLTextAreaElement).selectionStart)).toBe(4)
  await input.pressSequentially('@')
  await expect(page.getByTestId('mention-list')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('mention-list')).toHaveCount(0)
  await expect(page.locator('.bubble-stop')).toBeVisible()
  await expect(page.getByText('가람 끝났어요.')).toBeVisible({ timeout: 30_000 })
})

test('Korean typed after @ filters the list, Enter while composing neither picks nor sends, and a leading consonant finds the name', async () => {
  const { world, id } = await groupOf('e2e-mention-ime', {})
  app = await world.launch()
  const page = await roomWindow(app, id)
  const input = page.getByTestId('bots-input')
  await input.fill('@서')
  await expect(options(page)).toHaveText([/서연/])
  const kept = await input.evaluate(node => {
    node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
    node.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '서' }))
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true, cancelable: true }))
    return (node as HTMLTextAreaElement).value
  })
  expect(kept).toBe('@서')
  await input.evaluate(node => { node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '서' })) })
  expect(await readBotTranscript(world.paths, id)).toEqual([])
  await input.fill('@ㅅ')
  await expect(options(page).filter({ hasText: '서연' })).toHaveCount(1)
})

test('a busy bot can be picked with a notice that it answers after its work, and the message still sends', async () => {
  const { world, id } = await groupOf('e2e-mention-busy', { 서연: [[{ say: '서연 자기 일 볼게요.' }, { wait: 6000 }, { say: '서연 자기 일 끝.' }], [{ say: '서연: 점심은 국수요.' }]] })
  app = await world.launch()
  const theirs = await say(app, world.bots['서연']!, '내 일 먼저 해줘')
  await expect(theirs.locator('.bubble-stop')).toBeVisible({ timeout: 20_000 })
  const page = await roomWindow(app, id)
  const input = page.getByTestId('bots-input')
  await input.fill('@서연 점심 뭐 먹지?')
  await expect(page.getByTestId('mention-busy')).toHaveText('서연은 하던 일이 끝나는 대로 답해요.')
  await input.press('Enter')
  await expect(page.getByText('서연: 점심은 국수요.')).toBeVisible({ timeout: 30_000 })
})

test('a bot from outside the group picked and sent joins with an event line, shows in the member strip, and answers', async () => {
  const { world, id } = await groupOf('e2e-mention-invite', { 도윤: [[{ say: '도윤이에요, 저도 볼게요.' }]] })
  app = await world.launch()
  const page = await roomWindow(app, id)
  const input = page.getByTestId('bots-input')
  await input.pressSequentially('@도')
  await expect(options(page)).toHaveText([/도윤/])
  await page.keyboard.press('Enter')
  await input.pressSequentially('내일 일정 같이 봐줘')
  await expect(page.getByTestId('mention-invite')).toHaveText('도윤을 이 방에 부를게요.')
  await input.press('Enter')
  await expect(page.getByTestId('room-event')).toHaveText('도윤 님이 들어왔어요.', { timeout: 20_000 })
  await expect(page.getByText('도윤이에요, 저도 볼게요.')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId(`member-${world.bots['도윤']!.id}`)).toBeVisible({ timeout: 10_000 })
  expect((await readRooms(world.paths))[0]!.members).toContain(world.bots['도윤']!.id)
})

test('an @ name that is no bot shows that no bot has that name, Enter sends the text as typed, and no bot or row is made', async () => {
  const { world, id } = await groupOf('e2e-mention-none', { 서연: [[{ say: '서연이 받았어요.' }]] })
  app = await world.launch()
  const page = await roomWindow(app, id)
  const before = (await loadBots(world.paths)).length
  const input = page.getByTestId('bots-input')
  await input.pressSequentially('@아무개')
  await expect(page.getByTestId('mention-none')).toHaveText('그런 이름의 봇이 없어요')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await readBotTranscript(world.paths, id)).map(turn => turn.text)[0], { timeout: 10_000 }).toBe('@아무개')
  expect((await loadBots(world.paths)).length).toBe(before)
  const list = await listWindow(app)
  await expect(list.getByTestId('list-section-mine').locator('.list-row')).toHaveCount(before)
})

test('under reduced motion the picker opens without moving, and no string in the group room, the sheet or the picker is a run of English words', async () => {
  const { world, id } = await groupOf('e2e-mention-still', {})
  app = await world.launch()
  const page = await roomWindow(app, id)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByTestId('bots-input').pressSequentially('@')
  const list = page.getByTestId('mention-list')
  await expect(list).toBeVisible()
  expect(await list.evaluate(node => getComputedStyle(node).animationName)).toBe('none')
  const shown = async (scope: Page) => (await scope.locator('body').innerText()).split('\n').filter(line => ENGLISH_RUN.test(line))
  expect(await shown(page)).toEqual([])
  const main = await listWindow(app)
  await main.getByTestId('list-plus').click()
  await main.getByTestId('list-new-group').click()
  await expect(main.getByTestId('group-sheet')).toBeVisible()
  expect((await main.getByTestId('group-sheet').innerText()).split('\n').filter(line => ENGLISH_RUN.test(line))).toEqual([])
})
