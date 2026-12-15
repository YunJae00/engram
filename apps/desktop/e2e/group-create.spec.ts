import { expect, test, type ElectronApplication } from '@playwright/test'
import { changeRooms, newRoom } from 'core'
import { peerWorld } from './peer-world.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const NAMES = ['미르', '가람', '나린', '다솜', '라온', '마루', '바다', '사랑']

test('the sheet makes nothing with one bot picked, and after six a seventh cannot be picked and the hint says so', async () => {
  const world = await peerWorld('e2e-group-sheet', NAMES, {})
  app = await world.launch()
  const page = await listWindow(app)
  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-new-group').click()
  const sheet = page.getByTestId('group-sheet'), make = page.getByTestId('group-create')
  await sheet.getByTestId(`group-pick-${world.bots['가람']!.id}`).click()
  await expect(make).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByTestId('group-hint')).toHaveText('두 명 이상 골라 주세요')
  await page.keyboard.press('Enter')
  await expect(sheet).toBeVisible()
  for (const name of ['나린', '다솜', '라온', '마루', '바다']) await sheet.getByTestId(`group-pick-${world.bots[name]!.id}`).click()
  await expect(make).not.toHaveAttribute('aria-disabled', 'true')
  await sheet.getByTestId(`group-pick-${world.bots['사랑']!.id}`).click()
  await expect(sheet.getByTestId(`group-pick-${world.bots['사랑']!.id}`).locator('input')).not.toBeChecked()
  await expect(sheet.locator('input:checked')).toHaveCount(6)
  await expect(page.getByTestId('group-hint')).toHaveText('여섯 명까지 함께할 수 있어요')
})

test('while one member speaks, the next line names the ones still to come, and a face in the member strip opens that bot\'s own room', async () => {
  const world = await peerWorld('e2e-group-next', NAMES.slice(0, 4), {
    가람: [[{ say: '가람이 먼저 볼게요.' }, { wait: 6000 }, { say: '가람 끝.' }]],
    나린: [[{ say: '나린 끝.' }]],
    다솜: [[{ say: '다솜 끝.' }]],
  })
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom(['가람', '나린', '다솜'].map(name => world.bots[name]!.id), bots); rooms.push(one); return one })
  const id = made.ok ? made.value.id : ''
  app = await world.launch()
  const page = await roomWindow(app, id)
  const input = page.getByTestId('bots-input')
  await input.fill('@가람 @나린 @다솜 오늘 일정 공유해줘')
  await input.press('Enter')
  await expect(page.getByText('가람이 먼저 볼게요.')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('room-next')).toHaveText('다음: 나린, 다솜')
  await expect(page.getByText('다솜 끝.')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('room-next')).toHaveCount(0)
  await page.getByTestId(`member-${world.bots['나린']!.id}`).click()
  const list = await listWindow(app)
  await expect.poll(async () => app!.windows().some(win => win.url().endsWith(`#room/${encodeURIComponent(world.bots['나린']!.id)}`)) || await list.getByTestId('main-room').locator(`[data-room="${world.bots['나린']!.id}"]`).count() > 0, { timeout: 10_000 }).toBe(true)
})

test('under reduced motion the group sheet and the new row enter without moving', async () => {
  const world = await peerWorld('e2e-group-still', NAMES.slice(0, 3), {})
  app = await world.launch()
  const page = await listWindow(app)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-new-group').click()
  const sheet = page.getByTestId('group-sheet')
  await expect(sheet).toBeVisible()
  expect(await sheet.evaluate(node => [getComputedStyle(node).animationName, getComputedStyle(node.parentElement!).animationName])).toEqual(['none', 'none'])
  for (const name of ['가람', '나린']) await sheet.getByTestId(`group-pick-${world.bots[name]!.id}`).click()
  await page.getByTestId('group-create').click()
  const row = page.getByTestId('list-section-group').locator('.list-row')
  await expect(row).toHaveCount(1)
  expect(await row.evaluate(node => [node, ...node.querySelectorAll('*')].every(one => { const style = getComputedStyle(one); return style.animationName === 'none' && (style.transitionDuration === '0s' || style.transitionDuration.split(',').every(part => part.trim() === '0s')) }))).toBe(true)
  await shownRoom(page, (await row.getAttribute('data-testid'))!.slice('list-row-'.length))
})
