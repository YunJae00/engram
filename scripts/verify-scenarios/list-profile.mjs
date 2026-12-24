export async function run(page, { expect }) {
  await page.evaluate(() => globalThis.engram.settingsSet({ personName: 'Marlow Finch' }))
  const profile = page.getByTestId('list-me')
  await expect(profile).toHaveAttribute('title', 'Marlow Finch')
  await expect(page.getByTestId('list-profile')).toHaveCount(0)
  const order = await page.evaluate(() => {
    const box = selector => globalThis.document.querySelector(selector).getBoundingClientRect()
    const search = box('[data-testid="list-search"]'), mine = box('[data-testid="list-section-mine"]'), foot = box('[data-testid="list-me"]')
    return search.bottom <= mine.top && mine.bottom <= foot.top + 1
  })
  expect(order).toBe(true)

  const mine = page.getByTestId('list-section-mine')
  await expect(mine.locator('.list-section-head')).not.toBeEmpty()
  await expect(mine).toHaveAttribute('aria-label', (await mine.locator('.list-section-head').innerText()).trim())
  const bots = await mine.locator('.list-row').count()
  await expect(page.getByTestId('list-section-friend')).toHaveCount(0)
  await expect(page.getByTestId('list-no-friends')).toBeVisible()
  await expect(page.getByTestId('list-no-friends').locator('button')).toHaveCount(0)
  await expect(page.getByTestId('list-add-friend')).toHaveCount(0)

  const sheet = page.getByTestId('my-sheet')
  await profile.click()
  await expect(sheet).toHaveAttribute('role', 'dialog')
  await expect(sheet.locator('h2')).toHaveText('Marlow Finch')
  await expect(sheet.locator('.profile-line')).toContainText(String(bots))
  await expect(sheet.getByTestId('my-known')).toBeVisible()
  await expect(sheet.locator('input, textarea, select')).toHaveCount(0)
  await sheet.locator('.sheet-close').click()
  await expect(sheet).toHaveCount(0)

  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-plus-menu').getByTestId('list-add-friend').click()
  await expect(page.getByTestId('add-friend-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('add-friend-sheet')).toHaveCount(0)
  for (const gone of ['brain-graph']) await expect(page.getByTestId(gone)).toHaveCount(0)
  return { ok: true, evidence: `no profile block above search; search, the "mine" section (${bots} row) and the footer in order; list-me, titled with the saved name, opened my-sheet with the name, the bot count and what the bots know, nothing editable; list-no-friends was a line with no control, and add friend in the plus menu opened add-friend-sheet` }
}
