import { expect, test, type ElectronApplication } from '@playwright/test'
import { readRooms } from 'core'
import { peerWorld } from './peer-world.js'
import { listWindow, shownRoom } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

test('+ from the keyboard holds exactly 새 봇 then 새 그룹방; the group sheet makes a room of two picked with Space and opens it with the composer focused, and Esc returns focus to +', async () => {
  const world = await peerWorld('e2e-list-plus', ['미르', '가람', '나린'], {})
  app = await world.launch()
  const page = await listWindow(app)
  const plus = page.getByTestId('list-plus')
  await plus.focus()
  await page.keyboard.press('Enter')
  const menu = page.getByTestId('list-plus-menu')
  await expect(menu.getByRole('menuitem')).toHaveText(['새 봇', '새 그룹방'])
  await expect(page.getByTestId('list-new-bot')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('list-new-group')).toBeFocused()
  await page.keyboard.press('Enter')
  const sheet = page.getByTestId('group-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('input[type=text], textarea')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(plus).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(sheet).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Space')
  await page.keyboard.press('Enter')
  await expect(sheet).toHaveCount(0)
  await expect.poll(async () => (await readRooms(world.paths)).length, { timeout: 10_000 }).toBe(1)
  const id = (await readRooms(world.paths))[0]!.id
  const room = await shownRoom(page, id)
  await expect(room.getByTestId('bots-input')).toBeFocused({ timeout: 10_000 })
  await expect(page.getByTestId('list-section-group').getByTestId(`list-row-${id}`)).toBeVisible()
})

test('the add-friend row is the last stop of the arrow keys on the people tab, with or without friends; Enter opens its sheet and Esc gives focus back to it', async () => {
  const world = await peerWorld('e2e-list-foot', ['미르', '가람'], {})
  app = await world.launch()
  const page = await listWindow(app)
  await expect(page.getByTestId('list-no-friends')).toBeVisible()
  const foot = page.getByTestId('list-add-friend')
  await page.getByTestId(`list-row-${world.bots['미르']!.id}`).locator('button').focus()
  for (let n = 0; n < 4; n++) await page.keyboard.press('ArrowDown')
  await expect(foot).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('add-friend-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('add-friend-sheet')).toHaveCount(0)
  await expect(foot).toBeFocused()
})
