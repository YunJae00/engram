import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { appendBotTurn, createBot, initVault, loadBots, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow, shownRoom } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterAll(async () => {
  await closeTestApp(app)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

test('an old data folder opens on the list beside the lead\'s room, a click shows a room in place, a double click gives it one room window, and the room answers', async () => {
  await mkdir(TMP, { recursive: true })
  const root = await mkdtemp(join(TMP, 'e2e-messenger-')), userData = await mkdtemp(join(TMP, 'e2e-messenger-profile-')), mock = await mkdtemp(join(TMP, 'e2e-messenger-mock-'))
  dirs.push(root, userData, mock)
  await writeFile(join(mock, 'default.md'), 'The garden plan is ready.')
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  const garden = await createBot(paths, { name: 'Garden planner' })
  const archive = await createBot(paths, { name: 'Old archive' })
  const file = join(paths.cache, 'bots.json'), stored = JSON.parse(await readFile(file, 'utf8')) as { bots: { id: string; hidden?: true }[] }
  for (const bot of stored.bots) if (bot.id === archive.id) bot.hidden = true
  await writeFile(file, `${JSON.stringify(stored, null, 2)}\n`)
  await appendBotTurn(paths, garden.id, { role: 'user', text: 'Plan the spring planting.', at: '2026-01-06T09:00:00.000Z' })
  await appendBotTurn(paths, garden.id, { role: 'assistant', text: 'Tulips along the fence in March.', at: '2026-01-06T09:00:06.000Z' })
  await appendBotTurn(paths, archive.id, { role: 'assistant', text: 'Archived notes are kept.', at: '2026-01-04T07:00:00.000Z' })
  const bots = await loadBots(paths)
  const layout = `${JSON.stringify({ chat: { folders: [{ id: 'old-folder', name: 'Home' }], items: bots.map(bot => ({ id: bot.id, folder: bot.id === garden.id ? 'old-folder' : null, ...bot.id === archive.id ? { pinned: true } : {} })) }, routine: { folders: [], items: [] } }, null, 2)}\n`
  await writeFile(join(paths.cache, 'sidebar-layout.json'), layout)

  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1' },
  })
  const list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  await expect(list.getByTestId('list-profile')).toBeVisible()
  const mine = list.getByTestId('list-section-mine')
  await expect(mine).toContainText('My bots')
  await expect(mine.locator('.list-row')).toHaveCount(bots.length)
  for (const bot of bots) await expect(mine.getByTestId(`list-row-${bot.id}`)).toHaveCount(1)
  await expect(mine.locator('.list-row').first()).toHaveAttribute('data-testid', `list-row-${bots.find(bot => bot.primary)!.id}`)
  expect(await readFile(join(paths.cache, 'sidebar-layout.json'), 'utf8')).toBe(layout)
  expect(app.windows()).toHaveLength(1)

  const lead = bots.find(bot => bot.primary)!.id
  await shownRoom(list, lead)
  await mine.getByTestId(`list-row-${garden.id}`).locator('button').click()
  const shown = await shownRoom(list, garden.id)
  await expect(shown.getByTestId('bots-thread')).toContainText('Tulips along the fence in March.')
  expect(app.windows()).toHaveLength(1)

  const hash = `#room/${encodeURIComponent(garden.id)}`
  const [room] = await Promise.all([
    app.waitForEvent('window', { predicate: win => win.url().endsWith(hash) }),
    mine.getByTestId(`list-row-${garden.id}`).locator('button').dblclick(),
  ])
  await shownRoom(list, lead)
  await expect(room.getByTestId('room-view')).toBeAttached()
  await expect(room.getByTestId('bots-thread')).toHaveAttribute('data-room', garden.id)
  await expect(room.getByTestId('bots-thread')).toContainText('Tulips along the fence in March.')
  expect(app.windows()).toHaveLength(2)

  const composer = room.getByTestId('bots-input')
  await composer.fill('What should go by the door?')
  await composer.press('Enter')
  await expect(room.locator('.bubble-turn.theirs').last()).toContainText('The garden plan is ready.', { timeout: 60_000 })
  await expect(list.locator('.bubble-turn')).toHaveCount(0)

  await mine.getByTestId(`list-row-${garden.id}`).locator('button').click()
  await expect.poll(async () => list.evaluate(() => window.engram.botsList().then(all => all.length))).toBe(bots.length)
  expect(app.windows()).toHaveLength(2)
  expect(app.windows().filter(win => win.url().endsWith(hash))).toHaveLength(1)
  expect(await readFile(join(paths.cache, 'sidebar-layout.json'), 'utf8')).toBe(layout)
})
