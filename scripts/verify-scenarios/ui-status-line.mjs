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

    const status = room.getByTestId('bots-typing')
    await expect(status).toHaveCount(1)
    await expect(status).toHaveAttribute('role', 'status')
    await expect(status.getByTestId('activity-names')).toHaveText('Tide table')
    await expect(status.getByTestId('activity-label')).toHaveText('Planning the steps')
    await expect(status).toHaveText('Tide table Planning the steps')
    await expect(thread.getByTestId('bots-typing')).toHaveCount(0)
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
          const line = globalThis.document.querySelector('[data-testid="bots-typing"]'), write = line.closest('.bots-write'), slot = line.closest('.activity-slot')
          const input = box(globalThis.document.querySelector('[data-testid="bots-input"]')), own = box(line), edge = box(write)
          return {
            outsideThread: !node.contains(line) && !!write,
            slotOutOfFlow: globalThis.getComputedStyle(slot).position === 'absolute' && box(slot).height === 24,
            aboveInput: own.bottom <= edge.top + 1 && own.bottom <= input.top,
            atInputEdge: own.left >= edge.left && own.left - edge.left <= 24,
            oneLine: globalThis.getComputedStyle(line).whiteSpace === 'nowrap' && own.height === 24,
            noFill: globalThis.getComputedStyle(line).backgroundColor === 'rgba(0, 0, 0, 0)',
            dots: line.querySelectorAll('.activity-dots i').length,
            faces: line.querySelectorAll('.avatar').length,
            strayRows: node.querySelectorAll('.bubble-typing, .bubble-turn.live, [data-testid="bots-thinking"], [data-testid="bots-typing"]').length,
          }
        }) })
      }
    }
    const good = entry => entry.outsideThread && entry.slotOutOfFlow && entry.aboveInput && entry.atInputEdge && entry.oneLine && entry.noFill && entry.dots === 3 && entry.faces === 0 && entry.strayRows === 0
    return { ok: evidence.length === 4 && evidence.every(good), evidence }
  } finally {
    await restoreSend(app)
  }
}
