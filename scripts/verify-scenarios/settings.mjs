const GROUPS = ['settings-theme', 'settings-shortcut', 'settings-ai', 'settings-start-fresh', 'settings-about']

export async function run(page, { expect }) {
  const view = page.getByTestId('settings-view')
  await page.getByTestId('list-settings').click()
  await expect(view).toHaveAttribute('role', 'dialog')
  await expect(view).toHaveAttribute('aria-modal', 'true')
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect(page.getByTestId('main-room').getByTestId('room-view')).toBeVisible()
  const drawn = await view.evaluate((node, ids) => [...node.querySelectorAll('section[data-testid]')].map(one => one.getAttribute('data-testid')).filter(id => ids.includes(id)), GROUPS)
  expect(drawn).toEqual(GROUPS)
  for (const id of GROUPS) await expect(view.getByTestId(id).locator('.settings-section-title')).not.toBeEmpty()

  const themes = view.getByTestId('settings-theme').locator('input[type="radio"]')
  await expect(themes).toHaveCount(3)
  for (const theme of ['dark', 'light']) {
    await view.getByTestId('settings-theme').locator('label', { has: page.locator(`input[value="${theme}"]`) }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    expect((await page.evaluate(() => globalThis.engram.settingsGet())).theme).toBe(theme)
  }
  await expect(view.getByTestId('settings-shortcut').locator('kbd')).toHaveCount(3)
  await expect(view.getByTestId('settings-version')).toHaveText(/^\d+\.\d+\.\d+/)
  await expect(view.getByTestId('settings-about').getByTestId('settings-update')).toBeVisible()
  await expect(view.getByTestId('settings-start-fresh').getByTestId('settings-reset')).toBeEnabled()

  await view.getByTestId('sheet-close').click()
  await expect(view).toHaveCount(0)
  await page.getByTestId('list-settings').click()
  await expect(view).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(view).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  return { ok: true, evidence: `list-settings opened settings-view as a sheet over the list and room with five sections in order (${GROUPS.join(', ')}); the theme radios changed html data-theme and the saved setting; version, update row and reset button were drawn; sheet-close and Escape each closed it` }
}
