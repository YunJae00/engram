import { expect, test, type ElectronApplication } from '@playwright/test'
import { appendBotTurn } from 'core'
import { scrollThread, threadAtFoot } from './navigation.js'
import { peerWorld, visibleRows } from './peer-world.js'
import { roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const RICH = '이번 주 정리예요.\n\n둘째 문단에 **굵은 말**이 있어요.\n\n- 하나\n- 둘\n\n| 도시 | 날씨 |\n| --- | --- |\n| 서울 | 맑음 |'

async function longRoom(prefix: string) {
  const world = await peerWorld(prefix, ['한별'], {})
  const bot = world.bots['한별']!
  const start = Date.now() - 3_600_000
  const expected: string[] = []
  for (let at = 0; at < 30; at++) {
    const asked = `${at + 1}번째 질문이에요`, said = at % 10 === 0 ? RICH : `${at + 1}번째 답이에요.`
    await appendBotTurn(world.paths, bot.id, { role: 'user', text: asked, at: new Date(start + at * 60_000).toISOString() })
    await appendBotTurn(world.paths, bot.id, { role: 'assistant', text: said, at: new Date(start + at * 60_000 + 30_000).toISOString() })
    expected.push(`나:${asked}`, `봇:${said}`)
  }
  app = await world.launch()
  const page = await roomWindow(app, bot.id)
  await expect(page.locator('.bubble-msg')).toHaveCount(60, { timeout: 30_000 })
  return { page, expected }
}

test('the row reader gives every row its shown text, the same for a turn the window has not drawn yet as for one on screen', async () => {
  const { page, expected } = await longRoom('e2e-visible-rows')
  const read = await page.locator('body').evaluate(body => {
    const nodes = [...body.querySelectorAll<HTMLElement>('.bubble-msg')]
    return { skipped: nodes.filter(node => !node.checkVisibility({ contentVisibilityAuto: true })).length, drawn: nodes.map(node => node.checkVisibility({ contentVisibilityAuto: true }) ? `${node.classList.contains('user') ? '나' : '봇'}:${node.innerText.replace(/\s+/g, ' ').trim()}` : '') }
  })
  expect(read.skipped).toBeGreaterThan(0)
  const rows = await visibleRows(page)
  expect(rows.filter((_, at) => read.drawn[at])).toEqual(read.drawn.filter(Boolean))
  const flat = (row: string) => row.replace(/\*\*|[|-]|\s/g, '')
  expect(rows.map(flat)).toEqual(expected.map(flat))
})

test('after a jump up the thread, a turn the window has not drawn yet cannot be hit, and the jump is over only when it can', async () => {
  const { page } = await longRoom('e2e-visible-rows-jump')
  const thread = page.locator('.bots-thread')
  await threadAtFoot(thread)
  const early = await thread.evaluate(node => {
    const bubble = node.querySelector<HTMLElement>('.bubble-msg')!, turn = bubble.closest<HTMLElement>('.bubble-turn')!
    node.scrollTop = 0
    const box = bubble.getBoundingClientRect(), hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)
    turn.style.contentVisibility = 'hidden'
    setTimeout(() => turn.style.removeProperty('content-visibility'), 600)
    return { inView: box.top >= node.getBoundingClientRect().top, onTurn: hit === turn }
  })
  expect(early).toEqual({ inView: true, onTurn: true })
  await scrollThread(thread, 'top')
  expect(await thread.evaluate(node => {
    const bubble = node.querySelector('.bubble-msg')!, box = bubble.getBoundingClientRect()
    return bubble.contains(document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2))
  })).toBe(true)
})
