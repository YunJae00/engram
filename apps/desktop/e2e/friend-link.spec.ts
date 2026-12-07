import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { FRIEND_LINK, initVault, loadBots, readBotTranscript, readFriends, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, createBotFromPlus, openActivity } from './navigation.js'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const LINK = new RegExp(`${FRIEND_LINK.replace(/[./]/g, '\\$&')}[\\w-]+\\.[\\w-]+`, 'g')
const apps: ElectronApplication[] = []

test.afterAll(async () => { for (const app of apps.splice(0)) await closeTestApp(app) })

interface Folders { root: string; mock: string; userData: string }
async function launch(name: string, again?: Folders): Promise<{ app: ElectronApplication; page: Page; paths: VaultPaths; bot: string; folders: Folders }> {
  await mkdir(TMP, { recursive: true })
  const root = again?.root ?? await mkdtemp(join(TMP, `e2e-friend-${name}-`)), mock = again?.mock ?? await mkdtemp(join(TMP, `e2e-friend-mock-${name}-`))
  await writeFile(join(mock, 'BOT-STEP.json'), '{"tool":"friend","args":{{task}}}')
  await writeFile(join(mock, 'BOT-ANSWER.md'), 'Sure. {{done}}')
  await writeFile(join(mock, 'default.md'), '네.')
  const paths = await initVault(root, { git: false }), userData = again?.userData ?? await mkdtemp(join(TMP, `e2e-friend-userdata-${name}-`))
  if (!again) await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1', ENGRAM_FRIEND_LOOPBACK: '1' },
  })
  apps.push(app)
  const page = await app.firstWindow()
  await expect(page.getByTestId('shell')).toBeVisible()
  await openActivity(page, 'bots')
  if (!again) await createBotFromPlus(page, name)
  const bot = (await loadBots(paths)).find(one => one.name === name)!.id
  return { app, page, paths, bot, folders: { root, mock, userData } }
}

async function say(side: Awaited<ReturnType<typeof launch>>, args: Record<string, unknown>): Promise<string[]> {
  const before = (await readBotTranscript(side.paths, side.bot, 200)).length
  const composer = side.page.getByTestId('bots-view').getByTestId('bots-input')
  await composer.fill(JSON.stringify(args))
  await composer.press('Enter')
  let links: string[] = []
  await expect.poll(async () => {
    const turns = await readBotTranscript(side.paths, side.bot, 200)
    const answers = turns.slice(before).filter(turn => turn.role === 'assistant').map(turn => turn.text)
    links = answers.flatMap(text => text.match(LINK) ?? [])
    return answers.join('').length
  }, { timeout: 60_000 }).toBeGreaterThan(0)
  return links
}

test('two apps become friends by an invite and a reply over the real link, and each lists the other', async () => {
  const shop = await launch('Sawdust'), friend = await launch('Plane')
  const [invite] = await say(shop, { invite: true })
  expect(invite).toBeDefined()
  const reply = (await say(friend, { accept: invite })).at(-1)
  expect(reply).toBeDefined()
  expect(reply).not.toBe(invite)
  await say(shop, { accept: reply })
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  await expect.poll(async () => (await readFriends(friend.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])

  const row = shop.page.getByTestId('sidebar-friend')
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  const opened = shop.app.waitForEvent('window')
  await row.click()
  const room = await opened
  await expect(room.getByTestId('room-view')).toBeVisible()
  await expect(room.getByTestId('room-thread')).toHaveCount(1)
  await expect(room.getByTestId('bots-input')).toHaveCount(1)
  await expect(room.getByTestId('app-sidebar')).toHaveCount(0)
  await expect(room.getByTestId('bots-view')).toHaveCount(0)
  await expect(shop.page.getByTestId('bots-view')).toBeVisible()
  const windows = shop.app.windows().length
  await row.click()
  await room.waitForTimeout(1_000)
  expect(shop.app.windows().length).toBe(windows)

  const id = `friend-${(await readFriends(shop.paths)).friends[0]!.id.slice(0, 16)}`
  await room.getByTestId('bots-input').fill('What did your team finish this week?')
  await room.getByTestId('bots-input').press('Enter')
  await expect.poll(async () => (await readBotTranscript(shop.paths, id, 50)).map(turn => turn.role), { timeout: 60_000 }).toEqual(['user', 'assistant'])
  await expect(room.getByTestId('room-thread').locator('.bubble-msg.assistant, [data-testid="room-state"]').first()).toBeVisible()
})

test('after one app is closed and started again, the two reach each other from saved info and a question is answered with no new invite', async () => {
  const shop = await launch('Chisel'), friend = await launch('Rasp')
  const [invite] = await say(shop, { invite: true })
  await say(shop, { accept: (await say(friend, { accept: invite })).at(-1) })
  await expect.poll(async () => (await readFriends(friend.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  await closeTestApp(friend.app)
  apps.splice(apps.indexOf(friend.app), 1)
  const back = await launch('Rasp', friend.folders)
  await expect.poll(async () => (await readFriends(back.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  const row = shop.page.getByTestId('sidebar-friend')
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  const opened = shop.app.waitForEvent('window')
  await row.click()
  const room = await opened
  const id = `friend-${(await readFriends(shop.paths)).friends[0]!.id.slice(0, 16)}`
  await room.getByTestId('bots-input').fill('Is the bench finished?')
  await room.getByTestId('bots-input').press('Enter')
  await expect.poll(async () => (await readBotTranscript(shop.paths, id, 50)).filter(turn => turn.role === 'assistant' && turn.text.trim()).length, { timeout: 120_000 }).toBe(1)
  const far = `friend-${(await readFriends(back.paths)).friends[0]!.id.slice(0, 16)}`
  await expect.poll(async () => (await readBotTranscript(back.paths, far, 50)).filter(turn => turn.text === 'Is the bench finished?').length, { timeout: 30_000 }).toBe(1)
})
