export async function run(page, { app, expect }) {
  const bots = () => page.evaluate(() => globalThis.engram.botsList())
  const before = await bots()
  const created = known => expect.poll(async () => (await bots()).filter(bot => !known.some(one => one.id === bot.id)).length).toBe(1).then(async () => (await bots()).find(bot => !known.some(one => one.id === bot.id)))
  const shown = bot => expect(page.getByTestId('main-room').locator(`[data-room="${bot.id}"]`)).toBeVisible()

  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-new-bot').click()
  const first = await created(before)
  await shown(first)
  await expect(page.getByTestId('list-plus-menu')).toHaveCount(0)
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  await expect(page.getByTestId(`list-row-${first.id}`).locator('.list-row-main')).toHaveAttribute('aria-current', 'true')
  await expect(page.getByTestId(`list-row-${first.id}`).locator('.list-row-name')).toHaveText(first.name)
  const naming = page.getByTestId('main-room').getByTestId('room-head').getByTestId('bot-name-field')
  await expect(naming).toBeFocused()
  await expect(naming).toHaveValue('')
  await expect(page.getByTestId('main-room').getByTestId('bot-empty')).toContainText(first.name)
  await expect(page.getByTestId('main-room').getByTestId('bots-input')).toBeEnabled()

  await page.keyboard.press('ControlOrMeta+n')
  const second = await created([...before, first])
  await shown(second)
  await expect(page.getByTestId('list-section-mine').locator('.list-row')).toHaveCount(before.length + 2)
  expect(app.windows().filter(win => win.url().includes('#room/'))).toHaveLength(0)
  return { ok: true, evidence: `list-new-bot made one bot ("${first.name}") with no dialog, selected its row and focused the empty name field in its room head in main-room; Ctrl/Cmd+N made one more; ${before.length + 2} rows, no room window` }
}
