import { makeBot, rowButton, showRoom, sized } from './lib/rooms.mjs'

export async function run(page, { app, expect }) {
  await sized(app, page, 1100, 760)
  const lead = (await page.evaluate(() => globalThis.engram.botsList())).find(bot => bot.primary).id
  const other = await makeBot(page, 'Night desk')
  const shell = page.getByTestId('main-shell')
  const pane = page.getByTestId('main-room')
  const roomWindows = () => app.windows().filter(win => win.url().includes('#room/'))
  await expect(pane.locator(`[data-room="${lead}"]`)).toBeVisible()

  const panes = await page.evaluate(() => {
    const box = selector => globalThis.document.querySelector(selector).getBoundingClientRect()
    const list = box('[data-testid="list-window"]'), divider = box('.main-shell > .pane-grip'), room = box('[data-testid="main-room"]')
    return { listWidth: Math.round(list.width), sideBySide: Math.round(list.right) === Math.round(room.left) && Math.abs((divider.left + divider.right) / 2 - list.right) <= divider.width, fills: Math.round(room.right) === globalThis.innerWidth && Math.round(list.height) === globalThis.innerHeight, separator: globalThis.document.querySelector('.main-shell > .pane-grip').getAttribute('role') }
  })
  expect(panes.listWidth).toBeGreaterThanOrEqual(260)
  expect(panes.listWidth).toBeLessThanOrEqual(360)
  expect({ ...panes, listWidth: 0 }).toEqual({ listWidth: 0, sideBySide: true, fills: true, separator: 'separator' })

  await showRoom(page, expect, other)
  await expect(pane.getByTestId('room-view')).toHaveCount(1)
  expect(roomWindows()).toHaveLength(0)

  const [detached] = await Promise.all([app.waitForEvent('window'), rowButton(page, other).dblclick()])
  await expect(detached.getByTestId('room-shell')).toBeVisible()
  await expect(detached.getByTestId('bots-thread')).toHaveAttribute('data-room', other)
  await expect(detached.getByTestId('list-window')).toHaveCount(0)
  await expect(pane.locator(`[data-room="${other}"]`)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => globalThis.engram.roomWindows())).toEqual([other])
  await detached.close()
  await expect.poll(() => page.evaluate(() => globalThis.engram.roomWindows())).toEqual([])

  await showRoom(page, expect, lead)
  await sized(app, page, 480, 760)
  await expect(shell).toHaveAttribute('data-narrow', 'true')
  await expect(pane).toHaveCount(0)
  await expect(page.getByTestId('list-window')).toBeVisible()
  await sized(app, page, 1100, 760)
  await expect(pane.getByTestId('room-view')).toBeVisible()
  for (const gone of ['mission-control', 'mission-tile-0', 'mission-layout-4']) await expect(page.getByTestId(gone)).toHaveCount(0)
  return { ok: true, evidence: `main-shell held the list (${panes.listWidth}px) and main-room side by side across the window; a click swapped the room in place, a double-click moved it to its own room-shell window and out of main-room, and under 560px the window showed the list alone` }
}
