import { appendBotTurn } from '../../packages/core/src/index.ts'
import { makeBot, rowButton, showRoom, tellAll } from './lib/rooms.mjs'

export async function run(page, { app, paths, expect }) {
  const bot = await makeBot(page, 'Field notes')
  const start = Date.now() - 3_600_000
  for (let index = 0; index < 24; index++) {
    const role = index % 2 ? 'assistant' : 'user'
    await appendBotTurn(paths, bot, { role, text: `Entry ${index + 1} from the ${role === 'user' ? 'walker' : 'keeper'}: the east marsh path was dry and the heron pair had moved two reed beds further north than last week.`, at: new Date(start + index * 60_000).toISOString() })
  }
  await appendBotTurn(paths, bot, { role: 'assistant', text: 'Closing line: **three** nests counted.', at: new Date().toISOString() })
  await tellAll(app, { type: 'room:changed', room: bot })
  const unread = rowButton(page, bot).getByTestId('list-unread')
  await expect(unread).toHaveText('1')

  const room = await showRoom(page, expect, bot)
  const thread = room.getByTestId('bots-thread')
  await expect(thread.locator('.bubble-msg.user')).toHaveCount(12)
  await expect(thread.locator('.bubble-msg.assistant')).toHaveCount(13)
  await expect(thread.locator('.bubble-msg.assistant').last().locator('strong')).toHaveText('three')
  await expect(thread.getByTestId('bubble-speaker').first()).toContainText('Field notes')
  await expect(thread.getByTestId('bot-empty')).toHaveCount(0)
  await expect(unread).toHaveCount(0)
  const sides = await thread.evaluate(node => {
    const box = selector => node.querySelector(selector).getBoundingClientRect()
    const own = node.getBoundingClientRect(), mine = box('.bubble-msg.user'), theirs = box('.bubble-msg.assistant')
    return { mineRight: mine.right > own.left + own.width / 2, theirsLeft: theirs.left < own.left + own.width / 2 && theirs.left < mine.left }
  })
  expect(sides).toEqual({ mineRight: true, theirsLeft: true })
  const gap = () => thread.evaluate(node => Math.round(node.scrollHeight - node.scrollTop - node.clientHeight))
  await expect.poll(gap).toBeLessThanOrEqual(2)
  await expect(room.getByTestId('room-jump')).toHaveCount(0)
  await thread.evaluate(node => { node.scrollTop = 0 })
  await expect(room.getByTestId('room-jump')).toBeVisible()
  await room.getByTestId('room-jump').click()
  await expect.poll(gap).toBeLessThanOrEqual(2)
  await expect(room.getByTestId('room-jump')).toHaveCount(0)
  return { ok: true, evidence: 'a room with 25 seeded turns showed list-unread 1, opened in main-room at the foot of bots-thread with the person on the right and the bot on the left under its name, cleared the badge, and room-jump appeared after scrolling up and returned to the foot' }
}
