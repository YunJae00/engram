import { appendBotTurn } from '../../packages/core/src/index.ts'
import { rowButton, showRoom, tellAll } from './lib/rooms.mjs'

export async function run(page, { app, paths, expect }) {
  const lead = (await page.evaluate(() => globalThis.engram.botsList())).find(bot => bot.primary)
  const id = await page.evaluate(async () => (await globalThis.engram.botCreate({ name: 'Bridge inspector', purpose: 'Checks the footbridge bolts each month' })).id)
  await appendBotTurn(paths, id, { role: 'assistant', text: 'All forty bolts on the north span are tight.', at: new Date(Date.now() - 120_000).toISOString() })
  await tellAll(app, { type: 'bots:changed' })

  const room = await showRoom(page, expect, id)
  const head = room.getByTestId('room-head')
  await expect(head.locator('.room-chip strong')).toHaveText('Bridge inspector')
  await expect(head.getByTestId('room-status')).toHaveCount(0)
  const placed = await room.evaluate(node => {
    const box = selector => node.querySelector(selector).getBoundingClientRect()
    const top = box('[data-testid="room-head"]'), thread = box('[data-testid="bots-thread"]'), own = node.getBoundingClientRect()
    return { headOnTop: Math.round(top.top - own.top) <= 1 && top.bottom <= thread.top + 1, tabs: node.querySelectorAll('[role="tab"]').length }
  })
  expect(placed).toEqual({ headOnTop: true, tabs: 0 })

  const sheet = page.getByTestId('profile-sheet')
  await rowButton(page, id).locator('.list-row-face').click()
  await expect(sheet).toHaveAttribute('role', 'dialog')
  await expect(sheet).toHaveAttribute('aria-modal', 'true')
  await expect(sheet.locator('h2')).toHaveText('Bridge inspector')
  await expect(sheet.getByTestId('profile-role')).toHaveText('Checks the footbridge bolts each month')
  await expect(sheet.locator('.profile-last')).toHaveText('All forty bolts on the north span are tight.')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)

  await showRoom(page, expect, lead.id)
  await rowButton(page, id).click({ button: 'right' })
  await expect(sheet.locator('h2')).toHaveText('Bridge inspector')
  await sheet.getByTestId('profile-chat').click()
  await expect(sheet).toHaveCount(0)
  await expect(room.locator(`[data-room="${id}"]`)).toBeVisible()
  await expect(rowButton(page, id)).toHaveAttribute('aria-current', 'true')

  await page.evaluate(one => globalThis.engram.botUpdate(one, { purpose: 'Counts the ferry ropes instead', notify: 'off' }), id)
  await expect(async () => {
    await page.keyboard.press('Escape')
    await rowButton(page, id).locator('.list-row-face').click({ timeout: 1_000 })
    await expect(sheet.getByTestId('profile-role')).toHaveText('Counts the ferry ropes instead', { timeout: 300 })
  }).toPass({ timeout: 5_000 })
  await page.keyboard.press('Escape')
  expect((await page.evaluate(() => globalThis.engram.botsList())).find(bot => bot.id === id).notify).toBe('off')
  for (const gone of ['bot-info-pane', 'bots-title-pill']) await expect(page.getByTestId(gone)).toHaveCount(0)
  return { ok: true, evidence: 'room-head named the bot above the thread with no tabs; the row face and a right-click each opened profile-sheet (name, role, last line), Escape closed it, profile-chat showed that room in main-room, and a role changed through botUpdate showed in the sheet' }
}
