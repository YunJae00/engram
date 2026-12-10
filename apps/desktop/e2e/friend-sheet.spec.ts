import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createBot, FRIEND_LINK, initVault, invitesIn, shownCode, readBotTranscript, readFriends, resetBotsToV2, type VaultPaths } from 'core'
import jsQR from 'jsqr'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { elided } from '../src/renderer/src/list/friendExchange.js'
import { listWindow, shownRoom } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const apps: ElectronApplication[] = []

test.afterAll(async () => { for (const app of apps.splice(0)) await closeTestApp(app) })

type Dirs = { root: string; mock: string; userData: string }

async function launch(name: string, person: string, bots: { name: string; purpose?: string }[], again?: Dirs): Promise<{ app: ElectronApplication; list: Page; paths: VaultPaths; dirs: Dirs }> {
  await mkdir(TMP, { recursive: true })
  const { root, mock, userData } = again ?? { root: await mkdtemp(join(TMP, `e2e-sheet-${name}-`)), mock: await mkdtemp(join(TMP, `e2e-sheet-mock-${name}-`)), userData: await mkdtemp(join(TMP, `e2e-sheet-userdata-${name}-`)) }
  if (!again) {
    await writeFile(join(mock, 'default.md'), 'Fine, thanks.')
    await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en', personName: person }))
  }
  const paths = await initVault(root, { git: false })
  if (!again) {
    await resetBotsToV2(paths)
    for (const bot of bots) await createBot(paths, bot)
  }
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1', ENGRAM_FRIEND_LOOPBACK: '1' },
  })
  apps.push(app)
  const list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  return { app, list, paths, dirs: { root, mock, userData } }
}

async function openSheet(list: Page): Promise<Locator> {
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-add-friend').click()
  const sheet = list.getByTestId('add-friend-sheet')
  await expect(sheet).toBeVisible()
  return sheet
}

async function scan(app: ElectronApplication, sheet: Locator): Promise<string> {
  const image = sheet.locator('.friend-code img')
  await expect(image).toBeVisible()
  const src = (await image.getAttribute('src'))!
  const { width, height, data } = await app.evaluate(({ nativeImage }, url) => {
    const one = nativeImage.createFromDataURL(url), size = one.getSize()
    return { width: size.width, height: size.height, data: [...one.toBitmap()] }
  }, src)
  const text = jsQR(new Uint8ClampedArray(data), width, height)?.data ?? ''
  expect(text.startsWith(FRIEND_LINK)).toBe(true)
  await expect(sheet).not.toContainText(text)
  await expect(sheet).not.toContainText(shownCode(text).slice(3, 11))
  const box = sheet.getByTestId('friend-code')
  await expect(box).toBeVisible()
  expect(await box.evaluate(el => getComputedStyle(el, '::after').content)).toBe(JSON.stringify(elided(shownCode(text))))
  await expect(sheet.getByTestId('friend-until')).toHaveText(/^Works until \d{1,2}:\d{2} [AP]M\.$/)
  await sheet.getByTestId('friend-copy').click()
  await expect(sheet.getByTestId('friend-copy')).toHaveText('Copied')
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText())
  expect(invitesIn(copied)).toEqual([shownCode(text)])
  return `Hi! Here it is:\n${copied}\nThanks`
}

test('two people become friends through the add-friend sheet, and one sees the other\'s bots as a section whose bots each answer in their own room', async () => {
  const near = await launch('near', 'Sodam', [])
  const far = await launch('far', 'Haram', [{ name: 'Chisel', purpose: 'finishing' }])

  const give = await openSheet(near.list)
  await expect(give.getByTestId('friend-give')).toHaveAttribute('aria-selected', 'true')
  const invite = await scan(near.app, give)

  const take = await openSheet(far.list)
  await take.getByTestId('friend-take').click()
  await take.getByTestId('friend-paste').fill(invite)
  await take.getByTestId('friend-open').click()
  const reply = await scan(far.app, take)
  expect(reply).not.toBe(invite)

  await give.getByTestId('friend-paste').fill(reply)
  await Promise.all([
    expect(give.locator('[data-testid=friend-outcome][data-ok=true]')).toContainText('Haram'),
    expect(take.locator('[data-testid=friend-outcome][data-ok=true]')).toContainText('Sodam'),
    give.getByTestId('friend-open').click(),
  ])
  await expect(take.locator('.friend-code')).toHaveCount(0)
  await expect(give.locator('.friend-code')).toHaveCount(0)
  await expect(take).toHaveCount(0)
  await expect(give).toHaveCount(0)

  await expect.poll(async () => (await readFriends(far.paths)).friends.map(one => [one.owner, one.status]), { timeout: 30_000 }).toEqual([['Sodam', 'active']])
  const section = near.list.getByTestId('list-section-friend')
  await expect(section.getByRole('heading')).toContainText('Haram')
  await expect(section.locator('.list-row-name')).toHaveText(['Openus', 'Chisel'], { timeout: 30_000 })

  const row = section.locator('.list-row', { hasText: 'Chisel' })
  const id = (await row.getAttribute('data-testid'))!.replace('list-row-', '')
  expect(id).toMatch(/^friend-[0-9a-f]{16}-bot-/)
  await row.locator('button').click()
  const room = await shownRoom(near.list, id)
  expect(near.app.windows().filter(win => win.url().includes('#room/'))).toHaveLength(0)
  await expect(room.getByTestId('room-head')).toContainText('Chisel')
  await expect(room.getByTestId('room-head')).toContainText('Haram')
  await room.getByTestId('bots-input').fill('How is the finishing going?')
  await room.getByTestId('bots-input').press('Enter')
  await expect.poll(async () => (await readBotTranscript(near.paths, id, 50)).filter(turn => turn.role === 'assistant' && turn.text).map(turn => turn.by?.name), { timeout: 60_000 }).toEqual(['Chisel'])
  await expect(room.getByTestId('room-thread').locator('.bubble-msg.assistant')).toHaveCount(1)

  const dot = section.getByRole('heading').locator('.list-dot')
  await expect(dot).toHaveAttribute('data-on', 'true')
  const quit = Date.now()
  apps.splice(apps.indexOf(far.app), 1)
  await closeTestApp(far.app)
  await expect(dot).not.toHaveAttribute('data-on', 'true', { timeout: 60_000 })
  await expect(room.getByTestId('friend-away')).toBeVisible()
  const off = Date.now() - quit
  const started = Date.now()
  await launch('far', 'Haram', [], far.dirs)
  await expect(dot).toHaveAttribute('data-on', 'true', { timeout: 60_000 })
  console.log(`presence: off ${(off / 1000).toFixed(1)} s after quit, on ${((Date.now() - started) / 1000).toFixed(1)} s after launch`)
  await expect(room.getByTestId('friend-away')).toHaveCount(0)
})
