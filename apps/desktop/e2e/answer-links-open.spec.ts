import { expect, test, _electron as electron } from '@playwright/test'
import { appendBotTurn, createBot, initVault } from 'core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const INLINE = 'https://www.weather.go.kr/w/busan'
const CELL = 'http://gwangju.example.kr/notice?id=7'

test('a plain click on a link in an answer opens it once in the system browser and leaves the room where it was', async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'answer-links-'))
  const userData = await mkdtemp(join(TMP, 'answer-links-user-'))
  const paths = await initVault(vault, { git: false })
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' },
  })
  try {
    await expect((await listWindow(app)).getByTestId('list-window')).toBeVisible()
    const bot = await createBot(paths, { name: 'Desk' })
    await appendBotTurn(paths, bot.id, { role: 'user', text: '부산이랑 광주 날씨 어디서 봤어?', at: new Date(Date.now() - 120_000).toISOString() })
    await appendBotTurn(paths, bot.id, { role: 'assistant', text: `부산은 [기상청 예보](${INLINE}) 기준이에요.\n\n| 도시 | 출처 |\n|---|---|\n| 광주 | [광주 시청 안내](${CELL}) |`, at: new Date(Date.now() - 60_000).toISOString() })
    const page = await roomWindow(app, bot.id)
    await app.evaluate(({ shell }) => {
      const opened: string[] = []
      Object.assign(globalThis, { __opened: opened })
      Object.defineProperty(shell, 'openExternal', { configurable: true, writable: true, value: async (url: string) => { opened.push(url) } })
    })
    const before = page.url()
    const answer = page.locator('.bubble-msg-body').last()
    await answer.getByRole('link', { name: '기상청 예보' }).click()
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual([INLINE])
    await answer.getByRole('link', { name: '광주 시청 안내' }).click()
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual([INLINE, CELL])
    expect(page.url()).toBe(before)
    await expect(answer).toContainText('부산은')
  } finally {
    await closeTestApp(app)
    await rm(vault, { recursive: true, force: true })
    await rm(userData, { recursive: true, force: true })
  }
})
