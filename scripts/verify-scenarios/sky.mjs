export async function run(page, { expect }) {
  await page.evaluate(() => globalThis.engram.settingsSet({ personName: 'Marlow Finch' }))
  const profile = page.getByTestId('list-profile')
  await expect(profile.locator('strong')).toHaveText('Marlow Finch')
  const sizes = await page.evaluate(() => {
    const box = selector => globalThis.document.querySelector(selector).getBoundingClientRect()
    const list = box('[data-testid="list-window"]'), block = box('[data-testid="list-profile"]'), search = box('[data-testid="list-search"]'), mine = box('[data-testid="list-section-mine"]'), foot = box('[data-testid="list-me"]')
    return { avatar: Math.round(box('[data-testid="list-profile"] > :first-child').width), order: block.bottom <= search.top && search.bottom <= mine.top && mine.bottom <= foot.top + 1, inside: block.left >= list.left && block.right <= list.right }
  })
  expect(sizes).toEqual({ avatar: 72, order: true, inside: true })

  const mine = page.getByTestId('list-section-mine')
  await expect(mine.locator('.list-section-head')).not.toBeEmpty()
  await expect(mine).toHaveAttribute('aria-label', (await mine.locator('.list-section-head').innerText()).trim())
  const bots = await mine.locator('.list-row').count()
  await expect(page.getByTestId('list-section-friend')).toHaveCount(0)
  await expect(page.getByTestId('list-no-friends').locator('button')).toBeVisible()

  const sheet = page.getByTestId('my-sheet')
  await profile.click()
  await expect(sheet).toHaveAttribute('role', 'dialog')
  await expect(sheet.locator('h2')).toHaveText('Marlow Finch')
  await expect(sheet.locator('.profile-line')).toContainText(String(bots))
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await page.getByTestId('list-me').click()
  await expect(sheet.locator('h2')).toHaveText('Marlow Finch')
  await sheet.locator('.sheet-close').click()
  await expect(sheet).toHaveCount(0)

  await page.getByTestId('list-no-friends').locator('button').click()
  await expect(page.getByTestId('add-friend-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('add-friend-sheet')).toHaveCount(0)
  for (const gone of ['sky-view', 'brain-graph']) await expect(page.getByTestId(gone)).toHaveCount(0)
  return { ok: true, evidence: `list-profile showed the saved name over a 72px avatar above search, the "mine" section (${bots} row) and the footer; list-profile and list-me each opened my-sheet with the name and bot count; list-no-friends offered add friend, which opened add-friend-sheet` }
}
