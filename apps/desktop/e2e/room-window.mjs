const SETTLED = '[data-testid=list-window], [data-testid=shell], [data-testid=onboarding], [data-testid=first-setup], [data-testid=vault-failed]'

export async function listWindow(app, timeout = 120_000) {
  const first = await app.firstWindow({ timeout })
  await first.waitForSelector(SETTLED, { state: 'attached', timeout })
  await first.waitForFunction(() => {
    const main = globalThis.document.querySelector('[data-testid=main-room]')
    const room = main?.querySelector('[data-testid=room-view]')
    return !main || (room ? !!room.querySelector('[data-testid=bots-input]') : !!main.querySelector('[data-testid=main-empty]'))
  }, null, { timeout })
  return first
}

export async function roomWindow(app, room, timeout = 120_000) {
  const list = await listWindow(app, timeout)
  if (!await list.locator('[data-testid=list-window]').count()) return list
  const id = room ?? await list.waitForFunction(async () => (await globalThis.engram.botsList()).find(bot => bot.primary)?.id, null, { timeout, polling: 250 }).then(handle => handle.jsonValue())
  const hash = `#room/${encodeURIComponent(id)}`
  const shown = () => app.windows().find(win => win.url().endsWith(hash))
  const open = () => list.evaluate(one => globalThis.engram.roomOpen(one), id)
  const existing = shown()
  const opened = existing ? await open().then(() => existing) : await Promise.all([app.waitForEvent('window', { predicate: win => win.url().endsWith(hash), timeout }), open()]).then(([win]) => win)
  await opened.waitForSelector('[data-testid=room-view]', { state: 'attached', timeout })
  return opened
}

export async function shownRoom(list, room, timeout = 120_000) {
  const pane = list.locator('[data-testid=main-room]')
  await pane.locator(`[data-room="${room}"]`).waitFor({ state: 'attached', timeout })
  return pane
}
