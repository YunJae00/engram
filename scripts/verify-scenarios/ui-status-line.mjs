import { appendBotTurn } from '../../packages/core/src/index.ts'
import { holdSend, makeBot, restoreSend, showRoom, sized, tellAll } from './lib/rooms.mjs'

export async function run(page, { app, paths, expect }) {
  const bot = await makeBot(page, 'Tide table')
  await appendBotTurn(paths, bot, { role: 'user', text: 'When is low water at the slipway?', at: '2026-11-02T06:00:00.000Z' })
  await appendBotTurn(paths, bot, { role: 'assistant', text: 'Low water at the slipway is at ten past four.', at: '2026-11-02T06:00:04.000Z' })
  const room = await showRoom(page, expect, bot)
  const thread = room.getByTestId('bots-thread')
  await expect(thread).toContainText('ten past four')
  await holdSend(app)
  try {
    const question = 'And the next high water after that?'
    await room.getByTestId('bots-input').fill(question)
    await room.getByTestId('bots-input-send').click()
    await expect.poll(() => app.evaluate(() => globalThis.heldSend.request?.message)).toBe(question)
    await tellAll(app, { type: 'bot:step', channel: `bot-${bot}`, line: 'task_plan: reading the tide table' })

    const status = thread.getByTestId('bots-typing')
    await expect(status).toHaveCount(1)
    await expect(status).toHaveAttribute('role', 'status')
    await expect(status).toHaveAttribute('aria-label', /Tide table/)
    await expect(room.getByTestId('bots-input-stop')).toBeVisible()
    await expect(room.getByTestId('room-head').locator('.room-chip')).toHaveText('Tide table')
    const evidence = []
    for (const width of [1100, 640]) {
      await sized(app, page, width, 760)
      for (const theme of ['light', 'dark']) {
        await page.evaluate(async value => globalThis.engram.settingsSet({ ...await globalThis.engram.settingsGet(), theme: value }), theme)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expect(status).toBeVisible()
        evidence.push({ width, theme, ...await thread.evaluate(node => {
          const box = one => one.getBoundingClientRect()
          const line = node.querySelector('[data-testid="bots-typing"]'), turn = line.closest('.bubble-turn')
          const answers = [...node.querySelectorAll('.bubble-msg.assistant:not(.pending)')], asked = [...node.querySelectorAll('.bubble-msg.user')].at(-1)
          const input = box(globalThis.document.querySelector('[data-testid="bots-input"]')), own = box(line), top = box(node)
          return {
            ownTurn: turn.classList.contains('theirs') && turn.querySelectorAll('.bubble-msg').length === 1,
            lastInThread: [...node.querySelectorAll('.bubble-turn')].at(-1) === turn,
            alignedWithAnswers: Math.abs(own.left - box(answers.at(-1)).left) <= 1,
            underTheQuestion: own.top >= box(asked).bottom,
            clearOfInput: own.bottom <= input.top && own.bottom <= top.bottom + 1,
            sameFill: globalThis.getComputedStyle(line).backgroundColor === globalThis.getComputedStyle(answers.at(-1)).backgroundColor,
            speakers: turn.querySelectorAll('[data-testid="bubble-speaker"]').length,
            strayRows: node.querySelectorAll('.bubble-typing, [data-testid="bots-thinking"]').length,
          }
        }) })
      }
    }
    const good = entry => entry.ownTurn && entry.lastInThread && entry.alignedWithAnswers && entry.underTheQuestion && entry.clearOfInput && entry.sameFill && entry.speakers === 1 && entry.strayRows === 0
    return { ok: evidence.length === 4 && evidence.every(good), evidence }
  } finally {
    await restoreSend(app)
  }
}
