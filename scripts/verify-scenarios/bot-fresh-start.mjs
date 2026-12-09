import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { appendBotTurn } from '../../packages/core/src/index.ts'
import { makeBot, showRoom } from './lib/rooms.mjs'

export async function run(page, { app, paths, expect }) {
  const bot = await makeBot(page, 'Seed counter')
  await appendBotTurn(paths, bot, { role: 'user', text: 'How many bean jars are left?', at: '2026-11-01T09:00:00.000Z' })
  await appendBotTurn(paths, bot, { role: 'assistant', text: 'Seven bean jars are left on the top shelf.', at: '2026-11-01T09:00:05.000Z' })
  const room = await showRoom(page, expect, bot)
  await expect(room.getByTestId('bots-thread')).toContainText('Seven bean jars are left on the top shelf.')
  for (const gone of ['bots-fresh', 'bots-fresh-confirm', 'bots-title-pill']) await expect(page.getByTestId(gone)).toHaveCount(0)

  const userData = await app.evaluate(({ app: electron, dialog }) => {
    globalThis.resetAsks = []
    dialog.showMessageBox = async (_owner, options) => { globalThis.resetAsks.push(options); return { response: options.cancelId, checkboxChecked: false } }
    return electron.getPath('userData')
  })
  await page.getByTestId('list-settings').click()
  const section = page.getByTestId('settings-start-fresh')
  const button = section.getByTestId('settings-reset')
  await expect(section.locator('.settings-item-description')).not.toBeEmpty()
  await button.click()
  await expect.poll(() => app.evaluate(() => globalThis.resetAsks.length)).toBe(1)
  await expect(button).toBeEnabled()
  const asked = await app.evaluate(() => globalThis.resetAsks.map(one => ({ type: one.type, buttons: one.buttons.length, defaultId: one.defaultId, cancelId: one.cancelId }))[0])
  expect(asked).toEqual({ type: 'warning', buttons: 2, defaultId: 0, cancelId: 0 })
  await expect(access(join(userData, 'reset-request.json'))).rejects.toThrow()
  await expect(section.locator('[role="alert"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-view')).toHaveCount(0)
  await expect(room.getByTestId('bots-thread')).toContainText('How many bean jars are left?')
  expect((await page.evaluate(() => globalThis.engram.botsList())).some(one => one.id === bot)).toBe(true)
  return { ok: true, evidence: 'a room has no start-over control; settings-start-fresh held the only reset, settings-reset asked one warning box that defaults to cancel, and cancelling wrote no reset request, kept the bot and its conversation and re-enabled the button' }
}
