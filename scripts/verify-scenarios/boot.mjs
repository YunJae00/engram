export async function run(page, { expect }) {
  await expect(page.getByTestId('list-shell')).toBeVisible()
  await expect(page.getByTestId('main-shell')).toBeVisible()
  await expect(page.getByTestId('list-profile')).toBeVisible()
  await expect(page.getByTestId('list-search')).toBeVisible()
  await expect(page.getByTestId('list-plus')).toBeVisible()
  await expect(page.getByTestId('list-tab-people')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('list-tab-chats')).toHaveAttribute('aria-selected', 'false')
  await expect(page.getByTestId('list-settings')).toBeVisible()
  const lead = page.getByTestId('list-section-mine').locator('.list-row-main').first()
  await expect(lead).toHaveAttribute('aria-current', 'true')
  const room = page.getByTestId('main-room')
  await expect(room.getByTestId('room-view')).toHaveAttribute('data-kind', 'bot')
  await expect(room.getByTestId('room-head')).toContainText((await lead.locator('.list-row-name').innerText()).trim())
  await expect(room.getByTestId('bots-thread')).toBeVisible()
  await expect(room.getByTestId('bots-input')).toBeVisible()
  return { ok: true, evidence: `one window with the list (profile, search, plus, tabs, settings) beside the lead bot's room (head, thread, input); title "${await page.title()}"` }
}
