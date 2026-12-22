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
