export async function run(page, { expect, openActivity }) {
  await openActivity(page, 'sky')
  await expect(page.getByTestId('sky-view')).toBeVisible()
  await expect(page.getByTestId('brain-graph')).toBeVisible()
  await expect(page.locator('main textarea:visible')).toHaveCount(0)
  return { ok: true, evidence: 'sky-view showed brain-graph and no message box' }
}
