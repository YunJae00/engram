import { tellAll } from './lib/rooms.mjs'

export async function run(page, { app, expect }) {
  const view = page.getByTestId('settings-view')
  const ai = view.getByTestId('settings-ai')
  await tellAll(app, { type: 'brain:setup' })
  await expect(ai).toBeVisible()
  const groups = ai.locator('.engine-connection[role="group"]')
  await expect(groups).toHaveCount(2)
  const found = {}
  for (const id of ['claude', 'codex']) {
    const status = ai.getByTestId(`brain-${id}-status`)
    await expect(status).toHaveAttribute('role', 'status')
    await expect(status).toHaveAttribute('data-connected', /^(true|false)$/)
    await expect(status.locator('.computer-spinner')).toHaveCount(0, { timeout: 30_000 })
    await expect(status).not.toBeEmpty()
    await expect(ai.getByTestId(`brain-${id}-accounts`)).toHaveAttribute('aria-expanded', 'false')
    found[id] = { connected: await status.getAttribute('data-connected'), status: (await status.innerText()).trim() }
  }
  await expect(groups.nth(0).getByTestId('brain-claude-status')).toHaveCount(1)
  await expect(groups.nth(1).getByTestId('brain-codex-status')).toHaveCount(1)
  await ai.getByTestId('brain-claude-accounts').click()
  await expect(ai.getByTestId('brain-claude-accounts')).toHaveAttribute('aria-expanded', 'true')
  await ai.getByTestId('brain-claude-accounts').click()
  await expect(ai.getByTestId('ai-check-filing')).toBeEnabled()
  await expect(page.getByTestId('connect-banner')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(view).toHaveCount(0)
  return { ok: true, evidence: { reached: 'a brain:setup event opened settings-view on the list window', providers: found, also: 'each provider group had one status line and an accounts toggle; ai-check-filing was enabled; no connect-banner' } }
}
