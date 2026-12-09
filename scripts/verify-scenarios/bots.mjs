import { makeBot, rowButton, showRoom } from './lib/rooms.mjs'

export async function run(page, { expect }) {
  const mine = page.getByTestId('list-section-mine')
  const rows = mine.locator('.list-row')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toHaveAttribute('data-kind', 'bot')
  const lead = (await page.evaluate(() => globalThis.engram.botsList())).find(bot => bot.primary)
  await expect(rowButton(page, lead.id)).toHaveAttribute('aria-current', 'true')
  await expect(rowButton(page, lead.id).locator('.list-row-name')).toHaveText(lead.name)

  const first = await makeBot(page, 'Ledger clerk')
  const second = await makeBot(page, 'Trip scout')
  await expect(rows).toHaveCount(3)
  await expect(rows.locator('.list-row-name')).toHaveText([lead.name, 'Ledger clerk', 'Trip scout'])
  for (const row of await rows.all()) {
    const face = await row.locator('.list-row-face').boundingBox()
    expect([Math.round(face.width), Math.round(face.height)]).toEqual([40, 40])
  }

  const room = await showRoom(page, expect, second)
  await expect(page.locator('.list-row-main[aria-current]')).toHaveCount(1)
  await expect(room.getByTestId('room-head')).toContainText('Trip scout')
  await expect(room.getByTestId('bot-empty')).toContainText('Trip scout')
  await showRoom(page, expect, first)
  await expect(room.getByTestId('room-head')).toContainText('Ledger clerk')
  expect(await page.evaluate(() => globalThis.engram.roomWindows())).toEqual([])
  return { ok: true, evidence: 'list-section-mine listed the lead first, then two created bots with 40px faces; a click selected one row at a time and swapped the room in main-room with no room window' }
}
