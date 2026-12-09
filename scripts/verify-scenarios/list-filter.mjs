import { appendBotTurn } from '../../packages/core/src/index.ts'
import { makeBot, rowButton, tellAll } from './lib/rooms.mjs'

export async function run(page, { app, paths, expect }) {
  const harbor = await makeBot(page, 'Harbor log')
  const quill = await makeBot(page, 'Quill desk')
  const at = minutes => new Date(Date.now() - minutes * 60_000).toISOString()
  await appendBotTurn(paths, harbor, { role: 'user', text: 'Which pier takes the grain barge?', at: at(9) })
  await appendBotTurn(paths, harbor, { role: 'assistant', text: 'Pier nine takes the grain barge at dawn.', at: at(8) })
  await appendBotTurn(paths, quill, { role: 'assistant', text: 'The ink order ships on Thursday.', at: at(3) })
  await tellAll(app, { type: 'bots:changed' })

  const rows = page.locator('.list-row')
  const search = page.getByTestId('list-search')
  await expect(rows).toHaveCount(3)
  await expect(rowButton(page, harbor).locator('.list-row-line')).toHaveText('Pier nine takes the grain barge at dawn.')
  await expect(rowButton(page, quill).locator('.list-row-time')).not.toBeEmpty()

  await page.keyboard.press('ControlOrMeta+f')
  await expect(search).toBeFocused()
  await search.fill('quill')
  await expect(rows).toHaveCount(1)
  await expect(rows.locator('.list-row-name mark')).toHaveText('Quill')
  await search.fill('grain barge')
  await expect(rows).toHaveCount(1)
  await expect(page.getByTestId(`list-row-${harbor}`).locator('.list-row-line mark')).toHaveText('grain barge')
  await search.fill('no such row anywhere')
  await expect(rows).toHaveCount(0)
  await expect(page.locator('.list-panel .list-empty')).toBeVisible()
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await expect(search).not.toBeFocused()
  await expect(rows).toHaveCount(3)

  await page.getByTestId('list-tab-chats').click()
  await expect(page.getByTestId('list-tab-chats')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('list-section-mine')).toHaveCount(0)
  const chats = page.getByTestId('list-chats').locator('.list-row')
  await expect(chats.locator('.list-row-name')).toHaveText(['Quill desk', 'Harbor log'])
  await search.fill('pier nine')
  await expect(chats).toHaveCount(1)
  await search.press('Enter')
  await expect(page.getByTestId('main-room').locator(`[data-room="${harbor}"]`)).toBeVisible()
  await expect(rowButton(page, harbor)).toHaveAttribute('aria-current', 'true')
  return { ok: true, evidence: 'three rows with last line and time; Ctrl/Cmd+F focused list-search; a name and a last-line query each left one marked row, a miss showed the empty line, Escape cleared it; the chats tab listed only rooms with a conversation, newest first, and Enter opened the hit in main-room' }
}
