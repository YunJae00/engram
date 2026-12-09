export function makeBot(page, name) {
  return page.evaluate(async one => (await globalThis.engram.botCreate({ name: one })).id, name)
}

export function rowButton(page, room) {
  return page.getByTestId(`list-row-${room}`).locator('.list-row-main')
}

export async function showRoom(page, expect, room) {
  await rowButton(page, room).click()
  const pane = page.getByTestId('main-room')
  await expect(pane.locator(`[data-room="${room}"]`)).toBeVisible()
  await expect(rowButton(page, room)).toHaveAttribute('aria-current', 'true')
  return pane
}

export async function sized(app, page, width, height) {
  await app.evaluate(({ BrowserWindow }, [url, w, h]) => {
    const win = BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)
    win.setMinimumSize(Math.min(320, w), Math.min(480, h))
    win.setContentSize(w, h)
  }, [page.url(), width, height])
  await page.waitForFunction(w => globalThis.innerWidth === w, width)
}

export function tellAll(app, event) {
  return app.evaluate(({ BrowserWindow }, payload) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', payload)
  }, event)
}

export async function speak(page, expect, uiLanguage) {
  await page.evaluate(value => globalThis.engram.settingsSet({ uiLanguage: value }), uiLanguage)
  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible({ timeout: 60_000 })
}

export function holdSend(app) {
  return app.evaluate(({ ipcMain }) => {
    globalThis.heldSend = { original: ipcMain._invokeHandlers.get('chat:send'), calls: 0 }
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', (_event, request) => new Promise(resolve => {
      Object.assign(globalThis.heldSend, { request, release: resolve, calls: globalThis.heldSend.calls + 1 })
    }))
  })
}

export function restoreSend(app) {
  return app.evaluate(({ ipcMain }) => {
    globalThis.heldSend.release?.()
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', globalThis.heldSend.original)
    delete globalThis.heldSend
  })
}

export function settle(page) {
  return page.evaluate(async () => {
    await Promise.all(globalThis.document.getAnimations().filter(one => one.effect?.getComputedTiming().iterations !== Infinity).map(one => one.finished.catch(() => undefined)))
    await new Promise(done => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(done)))
  })
}
