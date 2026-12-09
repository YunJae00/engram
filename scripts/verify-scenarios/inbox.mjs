import { makeBot, showRoom } from './lib/rooms.mjs'

export async function run(page, { expect }) {
  const bot = await makeBot(page, 'Mail sorter')
  await makeBot(page, 'Archive hand')
  const room = await showRoom(page, expect, bot)
  const input = room.getByTestId('bots-input')
  const send = room.getByTestId('bots-input-send')
  await expect(input).toBeEditable()
  await expect(send).toBeDisabled()
  await expect(room.getByTestId('bots-input-stop')).toHaveCount(0)

  await room.getByTestId('bots-input-add').click()
  const menu = room.getByTestId('composer-menu')
  await expect(menu).toHaveAttribute('role', 'menu')
  await expect(menu.getByRole('menuitem')).toHaveCount(2)
  await expect(menu.getByTestId('composer-add-file')).toBeVisible()
  await expect(menu.getByTestId('composer-add-photo')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(input).toBeFocused()

  await input.fill('@')
  const mentions = room.getByTestId('mention-list')
  await expect(mentions).toHaveAttribute('role', 'listbox')
  await expect(mentions.getByTestId('mention-option').filter({ hasText: 'Archive hand' })).toHaveCount(1)
  await input.fill('@Arch')
  await expect(mentions.getByTestId('mention-option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(mentions).toHaveCount(0)
  await expect(input).toHaveValue(/@Archive hand/)

  await input.fill('Sort the three unopened envelopes by sender.')
  await expect(send).toBeEnabled()
  const boxes = await room.evaluate(node => {
    const box = selector => node.querySelector(selector).getBoundingClientRect()
    const thread = box('[data-testid="bots-thread"]'), write = box('[data-testid="bots-input"]')
    return { below: write.top >= thread.bottom - 1, inside: write.bottom <= globalThis.innerHeight }
  })
  expect(boxes).toEqual({ below: true, inside: true })
  await input.fill('')
  await expect(send).toBeDisabled()
  return { ok: true, evidence: 'the room input sat under the thread; bots-input-add opened composer-menu with file and photo items and Escape returned focus; "@" listed the other bots in mention-list and Enter wrote the name; bots-input-send was enabled only with text' }
}
