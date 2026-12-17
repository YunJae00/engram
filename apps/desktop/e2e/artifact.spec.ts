import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, fileWorkTools, initVault, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { windowPng, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let page: Page
let paths: VaultPaths

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const root = await mkdtemp(join(TMP, 'e2e-artifact-'))
  paths = await initVault(root, { git: false })
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: {
      ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: await mkdtemp(join(TMP, 'e2e-artifact-userdata-')),
      ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: fileURLToPath(new URL('../../../fixtures/mock-responses', import.meta.url)),
      ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1',
    },
  })
  await expect((await listWindow(app)).getByTestId('list-window')).toBeVisible()
})
test.afterAll(async () => { await app?.close() })

async function screenshot(name: string) {
  await windowPng(app, page)
  await page.waitForTimeout(400)
  await writeFile(join(TMP, name), await windowPng(app, page))
}

test('created file links open generated artifacts in the thread and reject escaping links', async () => {
  const bot = await createBot(paths, { name: 'File output verification' })
  const tool = fileWorkTools({ directory: join(paths.cache, 'artifacts'), approveRead: async () => false }).find((tool) => tool.name === 'file_create_copy')!
  const artifact = JSON.parse(await tool.run({ name: '검증 결과.json', content: '{"verified":true}' }, { task: 'Create a test artifact.' })) as { path: string; markdownLink: string }
  const markdown = JSON.parse(await tool.run({ name: 'review.md', content: '# Review\n\n**Ready**\n\n<style>body { display: none }</style>\n\n[Run](javascript:alert%281%29)\n\n![Remote](https://example.com/track)\n\n[Docs](https://example.com/docs)' }, { task: 'Create a test artifact.' })) as { markdownLink: string }
  const report = JSON.parse(await tool.run({ name: 'Weekly summary.md', content: '# Weekly summary\n\nThe review is ready.\n\n| Work | Result |\n| --- | --- |\n| Source review | Complete |\n| Draft report | Ready |\n\n## Next steps\n\n- Review the assumptions.\n- Share after approval.\n\n' + Array.from({ length: 12 }, (_, index) => `### Detail ${index + 1}\n\nSupporting information stays readable without moving the file controls.\n`).join('\n') }, { task: 'Create a test artifact.' })) as { markdownLink: string }
  const workbookId = '0a1b2c3d-0000-4000-8000-00000000000a-draft.xlsx'
  const workbook = { path: join(paths.cache, 'artifacts', workbookId), markdownLink: `[draft.xlsx](engram-artifact:${encodeURIComponent(workbookId)})` }
  await writeFile(workbook.path, 'sheet')
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: `${artifact.markdownLink}\n\n${markdown.markdownLink}\n\n${report.markdownLink}\n\nThe sheet is ready: ${workbook.markdownLink}\n\n[Unavailable output](engram-artifact:../outside.txt)`, at: new Date().toISOString() })
  await app.evaluate(({ shell }) => {
    shell.showItemInFolder = (path: string) => { (globalThis as unknown as { revealedArtifact: string }).revealedArtifact = path }
    shell.openPath = async (path: string) => { (globalThis as unknown as { openedArtifact: string }).openedArtifact = path; return '' }
  })
  page = await roomWindow(app, bot.id)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await windowSize(app, page, 1280, 820)
  const panel = page.getByTestId('work-panel'), doc = panel.getByTestId('work-doc')
  await page.getByTestId('answer-file').filter({ hasText: 'draft.xlsx' }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { openedArtifact: string }).openedArtifact)).toBe(workbook.path)
  await expect(panel).toHaveCount(0)
  await page.getByTestId('answer-file').filter({ hasText: '검증 결과.json' }).locator('xpath=..').getByTestId('answer-file-reveal').click()
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { revealedArtifact: string }).revealedArtifact)).toBe(artifact.path)
  await expect(panel).toHaveCount(0)
  await page.getByTestId('answer-file').filter({ hasText: '검증 결과.json' }).click()
  await expect(doc.locator('pre')).toHaveText('{"verified":true}')
  expect(await page.evaluate(() => document.querySelectorAll(':modal, dialog[open]').length)).toBe(0)
  await page.getByTestId('answer-file').filter({ hasText: 'review.md' }).click()
  await expect(doc.getByRole('heading', { name: 'Review', exact: true })).toBeVisible()
  await expect(doc.locator('strong')).toHaveText('Ready')
  await expect(doc).toContainText('<style>body { display: none }</style>')
  await expect(doc.locator('style, script, iframe, img')).toHaveCount(0)
  await expect(doc.getByRole('link')).toHaveCount(1)
  await expect(doc.getByRole('link', { name: 'Docs', exact: true })).toHaveAttribute('href', 'https://example.com/docs')
  await expect(panel).toHaveAttribute('data-mode', 'docked')
  await expect(page.getByTestId('bots-input')).toBeEditable()
  expect(await panel.getByRole('tab').allInnerTexts()).toEqual(['검증 결과.json', 'review.md'])
  await page.getByTestId('answer-file').filter({ hasText: 'Weekly summary.md' }).click()
  await expect(doc.getByRole('heading', { name: 'Weekly summary', exact: true })).toBeVisible()
  await expect(panel.getByRole('tab', { selected: true })).toHaveText('Weekly summary.md')
  await windowSize(app, page, 600, 800)
  await page.setViewportSize({ width: 600, height: 800 })
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(value => window.engram.settingsSet({ theme: value }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await expect(panel.getByTestId('work-panel-close')).toBeVisible()
    await screenshot(`artifact-panel-${theme}-600.png`)
  }
  await doc.evaluate(node => { node.scrollTop = node.scrollHeight })
  expect(await doc.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
  await expect(panel.getByTestId('work-panel-close')).toBeInViewport()
  await expect(panel).toHaveAttribute('data-mode', 'sheet')
  await panel.getByTestId('work-panel-close').click()
  await expect(page.getByTestId('bots-input')).toBeEnabled()
  await page.getByTestId('answer-file').filter({ hasText: 'outside.txt' }).click()
  await expect(doc.getByRole('alert')).toHaveText('This file can\'t be opened. Ask the bot to check it.')
  expect(await app.evaluate(() => (globalThis as unknown as { revealedArtifact: string }).revealedArtifact)).toBe(artifact.path)
  await panel.getByTestId('work-panel-close').click()
  await expect(panel).toHaveCount(0)
})
