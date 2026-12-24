export async function run(page, { app, expect }) {
  await page.evaluate(() => globalThis.engram.toggleVoice())
  await expect.poll(() => app.windows().some((window) => window.url().endsWith('#voice'))).toBe(true)
  const popup = app.windows().find((window) => window.url().endsWith('#voice'))
  await expect(popup.getByTestId('voice-pill')).toBeVisible()
  await expect(popup.getByTestId('voice-input')).toBeVisible()
  await popup.getByTestId('voice-input').press('Escape')
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('#voice'))
    return win ? win.isVisible() : false
  })).toBe(false)
  return { ok: true, evidence: 'toggleVoice opened voice-pill with voice-input; Escape hid the #voice window' }
}
