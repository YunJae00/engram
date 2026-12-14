import { test, expect, _electron as electron } from '@playwright/test'
import { initVault, resetBotsToV2, createBot, appendBotTurn, createTask, updateTask, listTasks } from 'core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { listWindow, roomWindow } from './room-window.mjs'

type Left = { inert: boolean; hidden: string | null; name: string; duration: string; focusable: number }

test('an approval card leaves as an inert copy on the 220 ms token, and at once with reduced motion', async () => {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = await initVault(await mkdtemp(join(root, 'decision-motion-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Motion fixture' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '두 군데 다 눌러줘', at: new Date().toISOString() })
  const task = await createTask(paths, 'Press two buttons', bot.id)
  await updateTask(paths, task.id, value => {
    value.state = 'waiting'
    for (const id of ['first', 'second']) value.approvals.push({ id, words: `Confirm ${id}`, url: `https://example.test/${id}`, host: 'example.test', at: new Date().toISOString() })
  })
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(root, 'decision-motion-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1' },
  })
  try {
    const list = await listWindow(app, 60_000)
    await expect.poll(() => list.evaluate(() => window.engram.vaultReady()), { timeout: 60_000 }).toBe(true)
    const page = await roomWindow(app, bot.id)
    const cards = page.getByTestId('task-approvals')
    await expect(cards.locator('.decision-card')).toHaveCount(2)
    await page.evaluate(() => {
      const left: Left[] = []
      Object.assign(window, { left })
      new MutationObserver(changes => {
        for (const change of changes) for (const node of change.addedNodes) {
          if (!(node instanceof HTMLElement) || node.dataset['motion'] !== 'exit') continue
          const style = getComputedStyle(node)
          left.push({ inert: node.hasAttribute('inert'), hidden: node.getAttribute('aria-hidden'), name: style.animationName, duration: style.animationDuration, focusable: [...node.querySelectorAll('button')].filter(button => button.matches(':focus')).length })
        }
      }).observe(document.body, { childList: true, subtree: true })
    })
    const leftCards = () => page.evaluate(() => (window as unknown as { left: Left[] }).left)
    await page.getByTestId('task-approval-first').locator('button.secondary').first().click()
    await expect.poll(leftCards).toEqual([{ inert: true, hidden: 'true', name: 'fade-out', duration: '0.22s', focusable: 0 }])
    await expect(page.locator('.decision-motion [data-motion="exit"]')).toHaveCount(0)
    await expect(cards.locator('.decision-card')).toHaveCount(1)
    await expect.poll(async () => (await listTasks(paths))[0]!.approvals.map(one => one.answer)).toEqual(['decline', undefined])
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.getByTestId('task-approval-second').locator('button.primary').click()
    await expect(page.getByTestId('task-approval-second')).toHaveCount(0)
    expect(await leftCards()).toHaveLength(1)
    await expect.poll(async () => (await listTasks(paths))[0]!.approvals.map(one => one.answer)).toEqual(['decline', 'approve'])
    expect(await page.evaluate(() => document.getAnimations().filter(one => (one.effect?.getComputedTiming().duration as number) > 1).length)).toBe(0)
  } finally { await app.close() }
})
