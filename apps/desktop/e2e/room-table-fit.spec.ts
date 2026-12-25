import { expect, test, _electron as electron, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const CELLS = [
  (row: number) => `${(row + 1) * 48_300 + 1_284_600}`.replace(/\B(?=(\d{3})+$)/g, ',') + '원',
  (row: number) => `4/${row + 2}(목)→4/${row + 5}(일)`,
  (row: number) => `${63 + row}.5%`,
  (row: number) => `[살림가게](https://shop.example/item/${row})`,
  (row: number) => `벽에 다는 못은 따로 사야 하고 조립에는 넉넉히 이십 분쯤 걸리는 ${row + 1}번 선반이에요`,
  (row: number) => `https://catalog.example/furniture/racks/steel/four-tier/black/${row}/specification-sheet-and-care-guide`,
  (row: number) => `${row + 1}번`,
  (row: number) => `오전 ${40 + row}% · 오후 ${70 - row}%`,
]
const HEADS = ['값', '받는 날', '할인', '파는 곳', '메모', '안내서', '순번', '비 올 확률']
const table = (columns: number): string => {
  const picks = Array.from({ length: columns }, (_, at) => (at * 3 + columns) % CELLS.length)
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  return [line(picks.map(at => HEADS[at]!)), line(picks.map(() => '---')), ...[0, 1, 2].map(row => line(picks.map(at => CELLS[at]!(row))))].join('\n')
}

const problems = (page: Page) => page.evaluate(PROSE_EM => {
  const issues: string[] = []
  const root = document.documentElement, thread = document.querySelector('.bots-thread')!
  if (root.scrollWidth > root.clientWidth) issues.push(`the window scrolls sideways by ${root.scrollWidth - root.clientWidth}px`)
  if (thread.scrollWidth > thread.clientWidth) issues.push(`the thread scrolls sideways by ${thread.scrollWidth - thread.clientWidth}px`)
  const boxes = [...document.querySelectorAll('.answer-table')]
  if (boxes.length !== 7) issues.push(`${boxes.length} tables drawn`)
  for (const [at, box] of boxes.entries()) {
    const card = box.closest('.bubble-msg')!, name = `table ${at + 2}`
    if (card.scrollWidth > card.clientWidth) issues.push(`${name}: its card scrolls sideways`)
    if (box.getBoundingClientRect().right > card.getBoundingClientRect().right + 0.5) issues.push(`${name}: sticks out of its card`)
    const inner = box.querySelector('table')!
    if (inner.scrollWidth > box.clientWidth + 1 && !(getComputedStyle(box).overflowX === 'auto' && box.scrollWidth > box.clientWidth)) issues.push(`${name}: is wider than its box and the box does not scroll`)
    for (const cell of box.querySelectorAll('th, td')) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
      const tops = new Set<number>()
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const token of (node.textContent ?? '').matchAll(/\S+/g)) {
          const range = document.createRange()
          range.setStart(node, token.index); range.setEnd(node, token.index + token[0].length)
          const lines = new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top)))
          if (lines.size > 1) issues.push(`${name}: "${token[0]}" is split over ${lines.size} lines`)
          for (const top of lines) tops.add(top)
        }
      }
      if (cell.getAttribute('data-cell') === 'short' && tops.size > 1) issues.push(`${name}: the short cell "${cell.textContent}" takes more than one line`)
      const wide = cell.getBoundingClientRect().width, least = PROSE_EM * parseFloat(getComputedStyle(cell).fontSize)
      if ((cell.textContent ?? '').length >= 40 && wide < least - 0.5) issues.push(`${name}: a prose cell is ${Math.round(wide)}px wide, under ${least}px`)
    }
  }
  return issues
}, 16)

test('a table in an answer never splits a price, a date, a link or an address, keeps short cells on one line, gives a prose cell a readable width, and scrolls inside its own box instead of the card or the window, in a room\'s own window and beside the list', async () => {
  test.setTimeout(240_000)
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'room-table-fit-')), userData = await mkdtemp(join(TMP, 'room-table-fit-user-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'ko' }))
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: '바다', purpose: '' })
  const start = Date.now() - 600_000
  await appendBotTurn(paths, bot.id, { role: 'user', text: '선반 값 비교해줘', at: new Date(start).toISOString() })
  for (let columns = 2; columns <= 8; columns++) await appendBotTurn(paths, bot.id, { role: 'assistant', text: `${columns}칸짜리 표예요.\n\n${table(columns)}\n\n값은 오늘 본 것이에요.`, at: new Date(start + columns * 1000).toISOString() })
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' },
  })
  try {
    const main = await listWindow(app)
    await main.getByTestId(`list-row-${bot.id}`).click()
    await expect(main.locator('.answer-table')).toHaveCount(7)
    for (const width of [760, 1040]) {
      await windowSize(app, main, width, 700)
      await expect.poll(() => problems(main), { message: `ROOM-TABLE-FIT beside the list ${width}`, timeout: 10_000 }).toEqual([])
    }

    const page = await roomWindow(app, bot.id, 60_000)
    await expect(page.locator('.answer-table')).toHaveCount(7)
    for (const width of [360, 440, 760, 1040]) {
      await windowSize(app, page, width, 700)
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
      await expect.poll(() => problems(page), { message: `ROOM-TABLE-FIT ${width}`, timeout: 10_000 }).toEqual([])
    }
    await windowSize(app, page, 360, 700)
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.answer-table')].filter(box => box.scrollWidth > box.clientWidth).length), { message: 'wide tables scroll inside their own box at 360px' }).toBeGreaterThan(3)
    await page.evaluate(() => document.fonts.ready)
    expect(await page.evaluate(() => document.fonts.check('15px "Pretendard Variable"'))).toBe(true)
    const family = (target: Page, selector: string) => target.evaluate(one => getComputedStyle(document.querySelector(one)!).fontFamily, selector)
    for (const selector of ['.bubble-msg.assistant', '.bubble-msg.user', '.room-chip strong', '.chat-send-btn', '.chat-write textarea', '.answer-table td']) expect(await family(page, selector), selector).toMatch(/^"Pretendard Variable"/)
    for (const selector of ['.list-row-name', '.list-row-line', '.list-tabs button']) expect(await family(main, selector), selector).toMatch(/^"Pretendard Variable"/)
  } finally {
    await closeTestApp(app)
    await rm(vault, { recursive: true, force: true })
    await rm(userData, { recursive: true, force: true })
  }
})
