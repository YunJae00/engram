import { appendBotTurn } from '../../packages/core/src/index.ts'
import { pngFrame, sendAppFrames, showWebFrame } from './lib/frame-fixture.mjs'
import { makeBot, settle, showRoom, sized, tellAll } from './lib/rooms.mjs'

const URL = 'https://example.test/live'

export async function run(page, { app, paths, expect }) {
  const errors = []
  page.on('pageerror', error => errors.push(String(error)))
  const bot = await makeBot(page, 'Screen watcher')
  const other = await makeBot(page, 'Quiet room')
  await appendBotTurn(paths, bot, { role: 'user', text: 'Open the timetable page and read the first row.', at: '2026-11-03T10:00:00.000Z' })
  await appendBotTurn(paths, bot, { role: 'assistant', text: 'The first row is the 07:12 to the coast.', at: '2026-11-03T10:00:06.000Z' })
  await sized(app, page, 1440, 900)
  const room = await showRoom(page, expect, bot)
  const lane = `bot-${bot}`
  const frame = pngFrame({ width: 1280, height: 800 })
  const panel = room.getByTestId('work-panel')
  const chip = room.getByTestId('work-chip')
  const card = panel.getByTestId('preview-card')
  const layout = () => room.evaluate(node => {
    const box = selector => { const one = node.querySelector(selector)?.getBoundingClientRect(); return one && { left: one.left, top: one.top, right: one.right, bottom: one.bottom, width: one.width } }
    const side = box('[data-testid="work-panel"]'), chat = box('.bots-chat'), own = node.getBoundingClientRect()
    const covered = side ? [...node.querySelectorAll('.bots-chat textarea, .bots-chat .bubble-msg')].filter(one => { const at = one.getBoundingClientRect(); return Math.min(at.right, side.right) - Math.max(at.left, side.left) > 1 && Math.min(at.bottom, side.bottom) - Math.max(at.top, side.top) > 1 }).length : 0
    return { chat: Math.round(chat.width), panel: side ? Math.round(side.width) : 0, beside: !side || chat.right <= side.left + 1, inside: !side || (side.right <= own.right + 1 && side.bottom <= own.bottom + 1 && side.top >= own.top - 1), covered }
  })
  await expect(panel).toHaveCount(0)
  await expect(chip).toHaveCount(0)
  const bare = await layout()

  await showWebFrame(app, { lane, url: URL, frame })
  await expect(panel).toHaveAttribute('data-mode', 'docked')
  await expect(panel).toHaveAttribute('data-lane', lane)
  await expect(card.locator('canvas')).toHaveAttribute('data-painted', '', { timeout: 15_000 })
  await expect(card.locator('canvas')).toHaveAttribute('data-format', 'png')
  expect(await card.locator('canvas').evaluate(canvas => [canvas.width, canvas.height, ...canvas.getContext('2d').getImageData(256, 320, 1, 1).data])).toEqual([frame.width, frame.height, 220, 60, 60, 255])
  await expect(card.locator('.preview-card-caption')).toContainText('example.test')
  await expect(page.getByTestId('preview-deck')).toHaveCount(0)
  await settle(page)
  const docked = await layout()
  expect(docked).toEqual({ chat: bare.chat - 360, panel: 360, beside: true, inside: true, covered: 0 })
  await room.getByTestId('bots-input').fill('Read the second row too.')
  await expect(room.getByTestId('bots-input')).toHaveValue('Read the second row too.')

  await sendAppFrames(app, lane, ['Timetable sheet'], pngFrame({ width: 640, height: 400 }))
  await expect(panel.getByRole('tab')).toHaveCount(2)
  await expect(panel.getByRole('tab', { selected: true })).toHaveCount(1)
  await panel.getByRole('tab', { selected: false }).click()
  await expect(panel.getByTestId('preview-card')).toHaveCount(1)
  await panel.getByRole('tab', { selected: true }).press('ArrowRight')
  await expect(panel.getByRole('tab', { selected: true })).toHaveCount(1)
  await sendAppFrames(app, lane, [], frame)
  await expect(panel.getByRole('tab')).toHaveCount(0)

  await panel.getByTestId('work-panel-close').click()
  await expect(panel).toHaveCount(0)
  await expect(chip).toBeVisible()
  await settle(page)
  expect((await layout()).chat).toBe(bare.chat)
  await chip.click()
  await expect(card.locator('canvas')).toHaveAttribute('data-painted', '')
  await expect(chip).toHaveCount(0)

  const quiet = await showRoom(page, expect, other)
  await expect(quiet.getByTestId('work-panel')).toHaveCount(0)
  await expect(quiet.getByTestId('work-chip')).toHaveCount(0)
  await showRoom(page, expect, bot)
  await expect(panel).toHaveAttribute('data-lane', lane)

  await sized(app, page, 1000, 800)
  await expect(panel).toHaveAttribute('data-mode', 'sheet')
  await settle(page)
  const sheet = await layout()
  await panel.getByTestId('work-panel-close').click()
  await expect(chip).toBeVisible()
  expect([sheet.inside, sheet.panel, (await layout()).chat]).toEqual([true, 360, sheet.chat])
  await expect(room.getByTestId('bots-input')).toBeVisible()
  await tellAll(app, { type: 'bot:working', channel: lane, working: false })
  expect(errors).toEqual([])
  return { ok: true, evidence: `a real PNG page frame painted in work-panel docked 360px beside the chat (chat ${bare.chat}px to ${docked.chat}px, no bubble or input covered); an app frame added tabs; work-panel-close left work-chip and gave the width back, the chip reopened it; another room showed no panel; in a narrow window the panel opened as a sheet over the room` }
}
