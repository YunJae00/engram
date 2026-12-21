import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { appendBotTurn, createBot, initVault } from 'core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent, windowPng, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const SHOTS = join(TMP, 'answer-text-shots')
const BR_TABLE = '이번 주 일정이에요.\n\n| 요일 | 일정 |\n|---|---|\n| 월 | 오전 회의<br>오후 발표 |\n| 화 | 출장<br/>저녁 약속 |\n\n```\nnpm run build\n```'
const FILES_ONLY = '[회의록.docx](engram-artifact:0a1b2c3d-1111-2222-3333-444455556666-%ED%9A%8C%EC%9D%98%EB%A1%9D.docx)'
const LONG = Array.from({ length: 60 }, (_, index) => `${index + 1}. 서울 행사 ${index + 1}번은 코엑스에서 열려요.`).join('\n')

test('an answer card is finished text: <br> breaks lines, a files-only answer has no empty body, a long arrival stops at its top, and copy writes text and HTML', async () => {
  const vault = await mkdtemp(join(TMP, 'answer-text-vault-'))
  const userData = await mkdtemp(join(TMP, 'answer-text-user-'))
  await mkdir(SHOTS, { recursive: true })
  let app: ElectronApplication | undefined
  try {
    const paths = await initVault(vault, { git: false })
    app = await electron.launch({
      args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
      env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_BROWSER_EXTERNAL: '1' },
    })
    const list = await listWindow(app)
    const bot = await createBot(paths, { name: '지우' })
    const at = (index: number) => new Date(Date.now() - 60_000 + index * 1000).toISOString()
    for (let index = 0; index < 12; index++) await appendBotTurn(paths, bot.id, { role: index % 2 ? 'assistant' : 'user', text: `이전 대화 ${index}번이에요.`, at: at(index) })
    await appendBotTurn(paths, bot.id, { role: 'user', text: '이번 주 일정 표로 보여줘', at: at(12) })
    await appendBotTurn(paths, bot.id, { role: 'assistant', text: BR_TABLE, at: at(13) })
    await appendBotTurn(paths, bot.id, { role: 'user', text: '회의록 파일만 줘', at: at(14) })
    await appendBotTurn(paths, bot.id, { role: 'assistant', text: FILES_ONLY, at: at(15) })
    await appendBotTurn(paths, bot.id, { role: 'user', text: '다음 달 서울 행사 다 알려줘', at: at(16) })
    await list.reload()
    await expect(list.getByTestId(`list-row-${bot.id}`)).toBeVisible()
    const page = await roomWindow(app, bot.id)
    await windowSize(app, page, 1100, 760)
    const thread = page.locator('.bots-thread')
    await expect(thread).toContainText('오후 발표')

    const cards = page.locator('.bots-thread .bubble-msg.assistant')
    const table = cards.filter({ hasText: '오전 회의' })
    await expect(table.locator('td', { hasText: '오전 회의' }).locator('br')).toHaveCount(1)
    await expect(table).not.toContainText('<br')
    await table.scrollIntoViewIfNeeded()
    await windowPng(app, page, join(SHOTS, 'table-br.png'))

    const filed = cards.filter({ has: page.getByText('회의록.docx') })
    await expect(filed).toHaveCount(1)
    await expect(filed.locator('.bubble-msg-body')).toHaveCount(0)
    await expect(filed).not.toContainText('…')
    await expect(filed.locator('.answer-actions')).toHaveCount(0)
    await windowPng(app, page, join(SHOTS, 'files-only.png'))

    await app.evaluate(({ clipboard }) => clipboard.clear())
    await table.hover()
    await table.locator('.answer-actions button').click()
    await expect(table.locator('.answer-actions button')).toHaveAttribute('data-copied', 'true')
    const copied = await app.evaluate(({ clipboard }) => ({ text: clipboard.readText(), html: clipboard.readHTML() }))
    expect(copied.text).toContain('오전 회의\n오후 발표')
    expect(copied.text).not.toMatch(/\||<br|```/)
    expect(copied.html).toContain('<table>')
    expect(copied.html).toContain('오전 회의<br>오후 발표')
    expect(copied.html).not.toContain('data-copy-code')
    await expect(table.locator('.answer-actions button'), 'the check clears after 1800 ms').not.toHaveAttribute('data-copied', 'true', { timeout: 3000 })

    const code = table.locator('[data-copy-code]')
    await code.click({ force: true })
    await expect(code).toHaveAttribute('data-copied', 'true')
    await expect(table.locator('.answer-actions button[data-copied]'), 'the answer button keeps its own flag').toHaveCount(0)
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('npm run build\n')
    await expect(code, 'the code check clears after 1800 ms').not.toHaveAttribute('data-copied', 'true', { timeout: 3000 })

    const channel = `bot-${bot.id}`
    await thread.evaluate(node => { node.scrollTop = node.scrollHeight })
    await expect.poll(() => thread.evaluate(node => new Promise<number>(done => requestAnimationFrame(() => done(node.scrollHeight - node.clientHeight - node.scrollTop))))).toBe(0)
    await sendEngramEvent(app, { type: 'bot:working', channel, working: true })
    for (let from = 0; from < LONG.length; from += 40) await sendEngramEvent(app, { type: 'chat:token', channel, text: LONG.slice(from, from + 40) })
    const arriving = cards.filter({ hasText: '서울 행사 1번은' })
    await expect(arriving).toContainText('서울 행사 60번은')
    const place = () => thread.evaluate(node => {
      const card = [...node.querySelectorAll('.bubble-msg.assistant')].at(-1)!
      return { top: Math.round(card.getBoundingClientRect().top - node.getBoundingClientRect().top), foot: Math.round(node.scrollHeight - node.clientHeight - node.scrollTop) }
    })
    await expect.poll(async () => (await place()).top, 'the long card stops when its top reaches the top of the thread').toBe(0)
    expect((await place()).foot).toBeGreaterThan(200)
    await windowPng(app, page, join(SHOTS, 'long-arrival.png'))
    await appendBotTurn(paths, bot.id, { role: 'assistant', text: LONG, at: new Date().toISOString() })
    await sendEngramEvent(app, { type: 'chat:done', channel, text: LONG })
    await sendEngramEvent(app, { type: 'bot:working', channel, working: false })
    await expect(page.getByTestId('room-jump')).toBeVisible()
    await page.waitForTimeout(400)
    expect((await place()).top, 'the card stays put when it is done').toBe(0)
  } finally {
    await closeTestApp(app)
    await rm(vault, { recursive: true, force: true })
    await rm(userData, { recursive: true, force: true })
  }
})
