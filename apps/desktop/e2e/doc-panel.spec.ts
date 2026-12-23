import { expect, test, type ElectronApplication } from '@playwright/test'
import { appendBotTurn, artifactHref, saveArtifact } from 'core'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowPng, windowSize } from './navigation.js'
import { NO_ERROR, peerWorld, visibleRows } from './peer-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
let app: ElectronApplication | undefined

test.afterEach(async () => { await closeTestApp(app); app = undefined })

test('a document a bot made opens beside the chat, the chat stays usable, and a later change shows in the open tab', async () => {
  const world = await peerWorld('e2e-doc-panel', ['살림'], {})
  const keeper = world.bots['살림']!
  const artifacts = join(world.paths.cache, 'artifacts')
  const first = await saveArtifact(artifacts, '장보기.md', Buffer.from('# 장보기\n\n- 두부 두 모\n- 대파 한 단\n- 계란 한 판'))
  const second = await saveArtifact(artifacts, '장보기.md', Buffer.from('# 장보기\n\n- 두부 두 모\n- 계란 한 판'))
  await mkdir(join(world.paths.cache, 'hand-ins'), { recursive: true })
  await writeFile(join(world.paths.cache, 'hand-ins', 'previous'), `${second.artifact}\0${first.artifact}\n`)
  await appendBotTurn(world.paths, keeper.id, { role: 'user', text: '주말 장보기 목록 만들어 줘', at: new Date(Date.now() - 120_000).toISOString() })
  await appendBotTurn(world.paths, keeper.id, { role: 'assistant', text: '목록 만들었어요.', at: new Date(Date.now() - 110_000).toISOString(), files: [{ name: '장보기.md', href: artifactHref(first.artifact) }] })
  app = await world.launch({ [keeper.name]: [[{ say: `대파는 뺐어요.\n\n[장보기.md](engram-artifact:${artifactHref(second.artifact)})` }]] })
  await expect((await listWindow(app)).getByTestId('list-window')).toBeVisible()
  const page = await roomWindow(app, keeper.id)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await windowSize(app, page, 1280, 820)

  const thread = page.getByTestId('bots-thread'), panel = page.getByTestId('work-panel'), doc = panel.getByTestId('work-doc')
  await thread.getByTestId('answer-file').filter({ hasText: '장보기.md' }).click()
  await expect(panel).toBeVisible()
  await expect(panel).toHaveAttribute('data-mode', 'docked')
  await expect(panel.locator('.work-panel-title')).toHaveText('장보기.md')
  await expect(doc.getByRole('heading', { name: '장보기', exact: true })).toBeVisible()
  expect(await doc.locator('li').allInnerTexts()).toEqual(['두부 두 모', '대파 한 단', '계란 한 판'])
  expect(await page.evaluate(() => document.querySelectorAll(':modal, dialog[open]').length)).toBe(0)
  const box = { chat: await thread.boundingBox(), panel: await panel.boundingBox() }
  expect(box.panel!.x).toBeGreaterThanOrEqual(box.chat!.x + box.chat!.width - 1)
  await expect(thread.getByTestId('answer-file-newer')).toHaveCount(0)
  await mkdir(SHOTS, { recursive: true })
  await writeFile(join(SHOTS, 'B12-1-doc-beside-chat.png'), await windowPng(app, page))

  const grip = panel.getByTestId('pane-grip'), wide = () => panel.evaluate(node => node.getBoundingClientRect().width)
  const before = await wide(), edge = (await grip.boundingBox())!
  await page.mouse.move(edge.x + edge.width / 2, edge.y + 200)
  await page.mouse.down()
  await page.mouse.move(edge.x + edge.width / 2 - 80, edge.y + 200, { steps: 4 })
  await page.mouse.up()
  await expect.poll(wide).toBe(before + 80)
  await grip.press('ArrowRight')
  await expect.poll(wide).toBe(before + 64)
  await expect(grip).toHaveAttribute('aria-valuenow', String(before + 64))
  await expect(panel).toHaveAttribute('data-mode', 'docked')

  const input = page.getByTestId('bots-input')
  await expect(input).toBeEnabled()
  await input.fill('대파는 집에 있어, 빼 줘')
  await input.press('Enter')
  await expect(thread.getByText('대파는 뺐어요.')).toBeVisible({ timeout: 45_000 })
  await expect(panel).toBeVisible()
  await expect(doc).toHaveAttribute('data-file', second.artifact)
  await expect.poll(() => doc.locator('li').allInnerTexts()).toEqual(['두부 두 모', '계란 한 판'])
  const cards = thread.getByTestId('answer-file')
  await expect(cards).toHaveCount(2)
  await expect(cards.nth(0)).toHaveAttribute('data-file', first.artifact)
  await expect(cards.nth(1)).toHaveAttribute('data-file', second.artifact)
  const newer = thread.getByTestId('answer-file-newer')
  await expect(newer).toHaveCount(1)
  await expect(newer).toHaveText('아래에서 바뀌었어요')
  expect(await visibleRows(page)).toEqual(['나:주말 장보기 목록 만들어 줘', '봇:목록 만들었어요. 장보기.md MD · 1 KB 아래에서 바뀌었어요', '나:대파는 집에 있어, 빼 줘', '봇:대파는 뺐어요. 장보기.md MD · 1 KB'])
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
  await writeFile(join(SHOTS, 'B12-2-updated-card.png'), await windowPng(app, page))
  await newer.click()
  await expect(cards.nth(1)).toBeFocused()
})

test('a document that is still being read shows placeholder rows in the panel, then its text, and a file that cannot be read shows only the reason', async () => {
  const world = await peerWorld('e2e-doc-panel-loading', ['살림'], {})
  const keeper = world.bots['살림']!
  const kept = await saveArtifact(join(world.paths.cache, 'artifacts'), '이사 견적.md', Buffer.from('# 이사 견적\n\n- 포장 이사 두 곳'))
  await appendBotTurn(world.paths, keeper.id, { role: 'user', text: '이사 견적 적어 둬', at: new Date(Date.now() - 120_000).toISOString() })
  await appendBotTurn(world.paths, keeper.id, { role: 'assistant', text: '적어 뒀어요.', at: new Date(Date.now() - 110_000).toISOString(), files: [{ name: '이사 견적.md', href: artifactHref(kept.artifact) }] })
  app = await world.launch({})
  await expect((await listWindow(app)).getByTestId('list-window')).toBeVisible()
  const page = await roomWindow(app, keeper.id)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await windowSize(app, page, 1280, 820)
  const endRead = await holdReads(app)

  const panel = page.getByTestId('work-panel'), doc = panel.getByTestId('work-doc'), rows = doc.locator('.settings-skeleton-row')
  const card = page.getByTestId('bots-thread').getByTestId('answer-file').filter({ hasText: '이사 견적.md' })
  await card.click()
  await expect(doc.getByRole('status', { name: '파일 여는 중', exact: true })).toBeVisible()
  await expect(rows).toHaveCount(7)
  await expect(doc).toHaveAttribute('aria-busy', 'true')
  expect(await doc.evaluate(node => {
    const box = node.getBoundingClientRect(), row = node.querySelector('.settings-skeleton-row')!.getBoundingClientRect()
    return { left: Math.abs(row.left - box.left) <= 1, right: Math.abs(row.right - box.right) <= 1, scrolls: node.scrollWidth > node.clientWidth }
  })).toEqual({ left: true, right: true, scrolls: false })
  await mkdir(SHOTS, { recursive: true })
  await writeFile(join(SHOTS, 'doc-loading.png'), await windowPng(app, page))
  await endRead(false)
  await expect(doc.getByRole('heading', { name: '이사 견적', exact: true })).toBeVisible()
  await expect(rows).toHaveCount(0)
  await expect(doc).toHaveAttribute('aria-busy', 'false')

  await panel.getByTestId('work-panel-close').click()
  await expect(panel).toHaveCount(0)
  await card.click()
  await expect(rows).toHaveCount(7)
  await endRead(true)
  await expect(doc.getByRole('alert')).toBeVisible()
  await expect(rows).toHaveCount(0)
})

test('a newer version that is still being read keeps the old text readable where it was and says so, then takes its place, and shows only the reason when it cannot be read', async () => {
  const world = await peerWorld('e2e-doc-panel-newer', ['텃밭'], {})
  const keeper = world.bots['텃밭']!
  const artifacts = join(world.paths.cache, 'artifacts')
  const plan = (last: string) => Buffer.from(['# 텃밭 일지', '', ...Array.from({ length: 60 }, (_, day) => `- ${day + 1}일째 물 주기`), `- ${last}`].join('\n'))
  const first = await saveArtifact(artifacts, '텃밭 일지.md', plan('상추 심기'))
  const second = await saveArtifact(artifacts, '텃밭 일지.md', plan('고추 심기'))
  const third = await saveArtifact(artifacts, '텃밭 일지.md', plan('오이 심기'))
  await mkdir(join(world.paths.cache, 'hand-ins'), { recursive: true })
  await writeFile(join(world.paths.cache, 'hand-ins', 'previous'), `${second.artifact}\0${first.artifact}\n${third.artifact}\0${second.artifact}\n`)
  await appendBotTurn(world.paths, keeper.id, { role: 'user', text: '텃밭 일지 써 줘', at: new Date(Date.now() - 120_000).toISOString() })
  await appendBotTurn(world.paths, keeper.id, { role: 'assistant', text: '일지 써 뒀어요.', at: new Date(Date.now() - 110_000).toISOString(), files: [{ name: '텃밭 일지.md', href: artifactHref(first.artifact) }] })
  app = await world.launch({ [keeper.name]: [
    [{ say: `고추로 바꿨어요.\n\n[텃밭 일지.md](engram-artifact:${artifactHref(second.artifact)})` }],
    [{ say: `오이로 바꿨어요.\n\n[텃밭 일지.md](engram-artifact:${artifactHref(third.artifact)})` }],
  ] })
  await expect((await listWindow(app)).getByTestId('list-window')).toBeVisible()
  const page = await roomWindow(app, keeper.id)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await windowSize(app, page, 1280, 820)

  const thread = page.getByTestId('bots-thread'), doc = page.getByTestId('work-panel').getByTestId('work-doc')
  const rows = doc.locator('.settings-skeleton-row'), newer = doc.getByRole('status').filter({ hasText: '새 버전 여는 중' })
  const ask = async (words: string) => {
    await page.getByTestId('bots-input').fill(words)
    await page.getByTestId('bots-input').press('Enter')
  }
  await thread.getByTestId('answer-file').filter({ hasText: '텃밭 일지.md' }).click()
  await expect(doc.locator('li').last()).toHaveText('상추 심기')
  await expect(doc).toHaveAttribute('aria-busy', 'false')
  await expect(newer).toHaveCount(0)
  const place = () => doc.evaluate(node => node.scrollTop)
  await doc.evaluate(node => { node.scrollTop = 300 })
  expect(await place()).toBe(300)

  const endRead = await holdReads(app)
  await ask('상추 말고 고추로 해 줘')
  await expect(doc).toHaveAttribute('data-file', second.artifact, { timeout: 45_000 })
  await expect(doc).toHaveAttribute('aria-busy', 'true')
  await expect(newer).toBeVisible()
  expect(await newer.evaluate(node => {
    const box = node.parentElement!.getBoundingClientRect(), sign = node.getBoundingClientRect()
    return sign.top >= box.top && sign.bottom <= box.bottom + 1
  })).toBe(true)
  await expect(rows).toHaveCount(0)
  await expect(doc.locator('li').last()).toHaveText('상추 심기')
  expect(await place()).toBe(300)
  await mkdir(SHOTS, { recursive: true })
  await writeFile(join(SHOTS, 'doc-newer-loading.png'), await windowPng(app, page))
  await endRead(false)
  await expect(doc.locator('li').last()).toHaveText('고추 심기')
  await expect(newer).toHaveCount(0)
  await expect(doc).toHaveAttribute('aria-busy', 'false')
  expect(await place()).toBe(300)

  await ask('고추 말고 오이로 해 줘')
  await expect(doc).toHaveAttribute('data-file', third.artifact, { timeout: 45_000 })
  await expect(newer).toBeVisible()
  await expect(doc.locator('li').last()).toHaveText('고추 심기')
  await endRead(true)
  await expect(doc.getByRole('alert')).toBeVisible()
  await expect(newer).toHaveCount(0)
  await expect(doc.locator('li')).toHaveCount(0)
  await expect(doc).toHaveAttribute('aria-busy', 'false')
})

async function holdReads(app: ElectronApplication): Promise<(fails: boolean) => Promise<void>> {
  await app.evaluate(({ ipcMain }) => {
    const reads = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers, read = reads.get('artifact:read')!
    const held = globalThis as typeof globalThis & { endRead?: (fails: boolean) => void }
    ipcMain.removeHandler('artifact:read')
    ipcMain.handle('artifact:read', async (...args) => {
      if (await new Promise<boolean>(resolve => { held.endRead = resolve })) throw new Error('unreadable')
      return read(...args)
    })
  })
  return fails => app.evaluate((_electron, fails) => (globalThis as typeof globalThis & { endRead?: (fails: boolean) => void }).endRead!(fails), fails)
}
