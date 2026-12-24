import { appendBotTurn, createBot, readBotTranscript } from '../../packages/core/src/index.ts'

export async function run(page, { app, paths, expect, roomWindow }) {
  const work = ['page_steps: historical web edit', 'press: historical click Save', '<- historical tool output', 'Edit: historical.txt']
  const spoken = ['said: I found the page.', 'you: Keep the heading.']
  const bot = await createBot(paths, { name: 'Activity fixture' })
  const append = turn => appendBotTurn(paths, bot.id, { ...turn, at: new Date().toISOString() })
  await append({ role: 'user', text: 'Update the page.' })
  await append({ role: 'assistant', text: 'The page is updated.', work: [...work, ...spoken] })
  const room = await roomWindow(bot.id)
  const thread = room.getByTestId('bots-thread')
  const typing = thread.getByTestId('bots-typing')
  const broadcast = event => app.evaluate(({ BrowserWindow }, payload) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', payload)
  }, event)
  const noSteps = async () => { for (const line of work) await expect(thread).not.toContainText(line) }
  const preservedText = async () => {
    for (const text of ['Update the page.', 'The page is updated.']) await expect(thread).toContainText(text)
    for (const text of ['I found the page.', 'Keep the heading.']) await expect(thread).not.toContainText(text)
  }
  await preservedText()
  await noSteps()
  await expect(typing).toHaveCount(0)
  const evidence = [{ state: 'persisted history', toolsHidden: true, narrationHidden: true, answerPreserved: true }]
  await app.evaluate(({ ipcMain }) => {
    globalThis.activityFixture = { original: ipcMain._invokeHandlers.get('chat:send'), calls: 0 }
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', (_event, request) => new Promise(resolve => {
      Object.assign(globalThis.activityFixture, { request, release: resolve, calls: globalThis.activityFixture.calls + 1 })
    }))
  })
  try {
    for (const reducedMotion of ['no-preference', 'reduce']) {
      await room.emulateMedia({ reducedMotion })
      const question = `Check again with ${reducedMotion}.`
      const input = room.getByTestId('bots-input')
      await input.fill(question)
      await input.press('Enter')
      await expect.poll(() => app.evaluate(() => globalThis.activityFixture.request?.message)).toBe(question)
      await expect(typing).toHaveCount(1)
      await expect(typing).toHaveText('Thinking')
      await expect(room.getByTestId('room-head').locator('.room-chip')).toHaveText('Activity fixture')
      await expect(room.getByTestId('room-status')).toHaveCount(0)
      const liveWork = []
      for (const line of ['collect_results: current check', 'task_plan: current plan']) {
        liveWork.push(line)
        await broadcast({ type: 'bot:step', channel: `bot-${bot.id}`, line })
        await expect(typing).toHaveCount(1)
        await expect(typing).not.toHaveText('Thinking')
        await expect(thread).not.toContainText(line)
        await noSteps()
        await preservedText()
      }
      const face = thread.locator('.bubble-turn.live .avatar[data-state="working"]')
      await expect(face).toHaveCount(1)
      for (const [part, loop] of [['.avatar-body', 'avatar-breathe'], ['.avatar-hop', 'avatar-bob'], ['.avatar-scan', 'avatar-scan']]) {
        await expect(face.locator(part)).toHaveCSS('animation-name', reducedMotion === 'reduce' ? 'none' : loop)
      }
      await expect.poll(() => face.locator('.avatar-hop').evaluate(hop => hop.getBoundingClientRect().height)).toBeGreaterThan(0)
      await expect.poll(() => face.locator('.avatar-scan').evaluate(scan => scan.getBoundingClientRect().width)).toBeGreaterThan(0)
      await expect(thread.locator('.bubble-turn.live .avatar-look')).toHaveCSS('opacity', '1')
      const answer = `Checked with ${reducedMotion}.`
      await append({ role: 'user', text: question })
      await append({ role: 'assistant', text: answer, work: liveWork })
      await broadcast({ type: 'chat:done', channel: `bot-${bot.id}`, text: answer })
      await expect(typing).toHaveCount(0)
      await expect(room.getByTestId('room-status')).toHaveCount(0)
      await expect(thread).toContainText(answer)
      await app.evaluate(() => { globalThis.activityFixture.release(); delete globalThis.activityFixture.request })
      await room.reload()
      await expect(thread).toContainText(question)
      await expect(thread).toContainText(answer)
      await preservedText()
      await noSteps()
      await expect(typing).toHaveCount(0)
      evidence.push({ reducedMotion, typingShownWhileWorking: true, clearedOnDoneAndReload: true })
    }
    expect(await app.evaluate(() => globalThis.activityFixture.calls)).toBe(2)
    expect((await readBotTranscript(paths, bot.id))[1].work).toEqual([...work, ...spoken])
    return { ok: true, evidence }
  } finally {
    await app.evaluate(({ ipcMain }) => {
      globalThis.activityFixture.release?.()
      ipcMain.removeHandler('chat:send')
      ipcMain.handle('chat:send', globalThis.activityFixture.original)
      delete globalThis.activityFixture
    })
  }
}
