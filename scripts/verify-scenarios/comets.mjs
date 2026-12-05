export async function run(page, { expect }) {
  await expect(page.getByTestId('bots-view')).toBeVisible()
  await expect(page.getByTestId('comet-welcome')).toBeVisible()
  await expect(page.getByTestId('welcome-input')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+l')
  await expect(page.getByTestId('bots-view')).toBeVisible()
  return { ok: true, evidence: 'bots-view showed comet-welcome and welcome-input; Ctrl/Cmd+L kept bots-view' }
}
