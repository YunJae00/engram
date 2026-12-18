import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault, invitesIn, loadBots, readBotTranscript, readFriends, readOutbox, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, seededRoom, windowPng } from './navigation.js'
import { visibleRows } from './peer-world.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
const apps: ElectronApplication[] = []

test.afterAll(async () => { for (const app of apps.splice(0)) await closeTestApp(app) })

interface Folders { root: string; mock: string; userData: string }
async function launch(name: string, again?: Folders, extra: Record<string, string> = {}): Promise<{ app: ElectronApplication; list: Page; page: Page; paths: VaultPaths; bot: string; folders: Folders }> {
  await mkdir(TMP, { recursive: true })
  const root = again?.root ?? await mkdtemp(join(TMP, `e2e-friend-${name}-`)), mock = again?.mock ?? await mkdtemp(join(TMP, `e2e-friend-mock-${name}-`))
  await writeFile(join(mock, 'BOT-STEP.json'), '{"tool":"friend","args":{{task}}}')
  await writeFile(join(mock, 'BOT-ANSWER.md'), 'Sure. {{done}}')
  await writeFile(join(mock, 'default.md'), '네.')
  const paths = await initVault(root, { git: false }), userData = again?.userData ?? await mkdtemp(join(TMP, `e2e-friend-userdata-${name}-`))
  if (!again) await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1', ENGRAM_FRIEND_LOOPBACK: '1', ...extra },
  })
  apps.push(app)
  const list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  if (!again) await seededRoom(app, name)
  const bot = (await loadBots(paths)).find(one => one.name === name)!.id
  const page = await roomWindow(app, bot)
  return { app, list, page, paths, bot, folders: { root, mock, userData } }
}

async function say(side: Awaited<ReturnType<typeof launch>>, args: Record<string, unknown>): Promise<string[]> {
  const before = (await readBotTranscript(side.paths, side.bot, 200)).length
  const composer = side.page.getByTestId('room-view').getByTestId('bots-input')
  await composer.fill(JSON.stringify(args))
  await composer.press('Enter')
  let links: string[] = []
  await expect.poll(async () => {
    const turns = await readBotTranscript(side.paths, side.bot, 200)
    const answers = turns.slice(before).filter(turn => turn.role === 'assistant').map(turn => turn.text)
    links = answers.flatMap(invitesIn)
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

  const id = `friend-${(await readFriends(shop.paths)).friends[0]!.id.slice(0, 16)}`
  const row = shop.list.getByTestId('list-section-friend').getByTestId(`list-row-${id}`).locator('button')
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  const windows = shop.app.windows().length
  await row.click()
  const room = await shownRoom(shop.list, id)
  await expect(row).toHaveAttribute('aria-current', 'true')
  await expect(room.getByTestId('room-view')).toBeVisible()
  await expect(room.getByTestId('room-view')).toHaveAttribute('data-kind', 'friend')
  await expect(room.getByTestId('bots-thread')).toHaveCount(1)
  await expect(room.getByTestId('bots-input')).toHaveCount(1)
  await expect(room.getByTestId('work-chip')).toHaveCount(0)
  await expect(room.getByTestId('list-window')).toHaveCount(0)
  await expect(shop.page.getByTestId('bots-thread')).toBeVisible()
  await row.click()
  await shop.list.waitForTimeout(1_000)
  expect(shop.app.windows().length).toBe(windows)

  await room.getByTestId('bots-input').fill('What did your team finish this week?')
  await room.getByTestId('bots-input').press('Enter')
  await expect.poll(async () => (await readBotTranscript(shop.paths, id, 50)).map(turn => turn.role), { timeout: 60_000 }).toEqual(['user', 'assistant'])
  await expect(room.getByTestId('bots-thread').locator('.bubble-msg.assistant, [data-testid="room-state"]').first()).toBeVisible()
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
  const id = `friend-${(await readFriends(shop.paths)).friends[0]!.id.slice(0, 16)}`
  const row = shop.list.getByTestId(`list-row-${id}`).locator('button')
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  await row.click()
  const room = await shownRoom(shop.list, id)
  await room.getByTestId('bots-input').fill('Is the bench finished?')
  await room.getByTestId('bots-input').press('Enter')
  await expect.poll(async () => (await readBotTranscript(shop.paths, id, 50)).filter(turn => turn.role === 'assistant' && turn.text.trim()).length, { timeout: 120_000 }).toBe(1)
  const far = `friend-${(await readFriends(back.paths)).friends[0]!.id.slice(0, 16)}`
  await expect.poll(async () => (await Promise.all((await loadBots(back.paths)).map(one => readBotTranscript(back.paths, one.id, 50)))).flat().flatMap(turn => turn.heard ? [[turn.heard.question, turn.heard.state]] : []), { timeout: 30_000 }).toEqual([['Is the bench finished?', 'answered']])
  expect(await readBotTranscript(back.paths, far, 50)).toEqual([])
})

test('a question asked while the friend app is closed right after an answer reaches it once it starts again, with this app open the whole time', async () => {
  const shop = await launch('Gouge'), friend = await launch('Mallet')
  const [invite] = await say(shop, { invite: true })
  await say(shop, { accept: (await say(friend, { accept: invite })).at(-1) })
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  const id = `friend-${(await readFriends(shop.paths)).friends[0]!.id.slice(0, 16)}`
  const row = shop.list.getByTestId(`list-row-${id}`).locator('button')
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  await row.click()
  const room = await shownRoom(shop.list, id)
  const answered = async () => (await readBotTranscript(shop.paths, id, 50)).filter(turn => turn.role === 'assistant' && turn.text.trim()).length
  await room.getByTestId('bots-input').fill('Is the drawer glued?')
  await room.getByTestId('bots-input').press('Enter')
  await expect.poll(answered, { timeout: 120_000 }).toBe(1)
  const closing = closeTestApp(friend.app)
  apps.splice(apps.indexOf(friend.app), 1)
  await room.getByTestId('bots-input').fill('Is the shelf sanded?')
  await room.getByTestId('bots-input').press('Enter')
  await closing
  await launch('Mallet', friend.folders)
  await expect.poll(answered, { timeout: 30_000 }).toBe(2)
})

test('a question queued while the friend app is closed is answered after both apps quit and start again, friend first', async () => {
  const shop = await launch('Awl'), friend = await launch('Vise')
  const [invite] = await say(shop, { invite: true })
  await say(shop, { accept: (await say(friend, { accept: invite })).at(-1) })
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  await expect.poll(async () => (await readFriends(friend.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  await closeTestApp(friend.app)
  apps.splice(apps.indexOf(friend.app), 1)
  const id = `friend-${(await readFriends(shop.paths)).friends[0]!.id.slice(0, 16)}`
  const row = shop.list.getByTestId(`list-row-${id}`).locator('button')
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  await row.click()
  const room = await shownRoom(shop.list, id)
  await room.getByTestId('bots-input').fill('Are the hinges oiled?')
  await room.getByTestId('bots-input').press('Enter')
  await expect.poll(async () => (await readOutbox(shop.paths)).map(one => one.state), { timeout: 30_000 }).toEqual(['queued'])
  await closeTestApp(shop.app)
  apps.splice(apps.indexOf(shop.app), 1)
  await launch('Vise', friend.folders)
  const again = await launch('Awl', shop.folders)
  await expect.poll(async () => (await readBotTranscript(again.paths, id, 50)).filter(turn => turn.role === 'assistant' && turn.text.trim()).length, { timeout: 60_000 }).toBe(1)
  expect((await readOutbox(again.paths)).map(one => one.state)).toEqual(['answered'])
})

test('a friend app that quits and starts again several times is reached each time, and a question asked right after each start is answered while this app stays open', async () => {
  const shop = await launch('Plane'), friend = await launch('Spokeshave')
  const [invite] = await say(shop, { invite: true })
  await say(shop, { accept: (await say(friend, { accept: invite })).at(-1) })
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  await expect.poll(async () => (await readFriends(friend.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  const id = `friend-${(await readFriends(shop.paths)).friends[0]!.id.slice(0, 16)}`
  const row = shop.list.getByTestId(`list-row-${id}`).locator('button')
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  await row.click()
  const room = await shownRoom(shop.list, id)
  const answered = async () => (await readBotTranscript(shop.paths, id, 50)).filter(turn => turn.role === 'assistant' && turn.text.trim()).length
  let running = friend
  for (const [n, question] of ['Did the glue set overnight?', 'How many dowels are left?', 'Is the varnish dry yet?'].entries()) {
    await closeTestApp(running.app)
    apps.splice(apps.indexOf(running.app), 1)
    running = await launch('Spokeshave', friend.folders)
    await room.getByTestId('bots-input').fill(question)
    await room.getByTestId('bots-input').press('Enter')
    await expect.poll(answered, { timeout: 40_000 }).toBe(n + 1)
  }
})

test('a friend\'s bot is drawn like my own bot: its face thinks while my question is with it, its answer lands under its name with a time, and while it is away it is dimmed with the away line', async () => {
  const shop = await launch('Router'), friend = await launch('Jointer', undefined, { ENGRAM_TEST_MOCK_GAP_MS: '1500' })
  const [invite] = await say(shop, { invite: true })
  await say(shop, { accept: (await say(friend, { accept: invite })).at(-1) })
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  await expect.poll(async () => (await readFriends(friend.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  const id = `friend-${(await readFriends(shop.paths)).friends[0]!.id.slice(0, 16)}`
  const row = shop.list.getByTestId(`list-row-${id}`)
  await expect(row.locator('button')).toHaveCount(1, { timeout: 30_000 })
  await row.locator('button').click()
  const room = await shownRoom(shop.list, id)
  const head = room.getByTestId('room-head').locator('.avatar'), face = row.locator('.avatar')
  await expect(room.getByTestId('work-chip')).toHaveCount(0)
  await expect(head).toHaveAttribute('data-state', 'idle')
  await expect(head).not.toHaveAttribute('data-away', /.*/)
  await mkdir(SHOTS, { recursive: true })

  await room.getByTestId('bots-input').fill('Which clamp sizes do you have spare?')
  await room.getByTestId('bots-input').press('Enter')
  await expect(head).toHaveAttribute('data-state', 'thinking')
  await expect(face).toHaveAttribute('data-state', 'thinking')
  await writeFile(`${SHOTS}A1-1-friend-bot-thinking.png`, await windowPng(shop.app, shop.list))
  await expect.poll(async () => (await readBotTranscript(shop.paths, id, 50)).filter(turn => turn.role === 'assistant' && turn.text.trim()).length, { timeout: 60_000 }).toBe(1)
  await expect(head).toHaveAttribute('data-state', 'idle')
  const thread = room.getByTestId('bots-thread')
  await expect.poll(() => visibleRows(thread)).toEqual(['나:Which clamp sizes do you have spare?', expect.stringMatching(/^봇:\S/)])
  await expect(thread.getByTestId('bubble-speaker')).toHaveText(await room.getByTestId('room-head').locator('strong').innerText())
  await expect(thread.locator('.bubble-turn.theirs').getByTestId('bubble-stamp')).toHaveCount(1)
  await writeFile(`${SHOTS}A1-2-friend-bot-answer.png`, await windowPng(shop.app, shop.list))

  await closeTestApp(friend.app)
  apps.splice(apps.indexOf(friend.app), 1)
  await expect(head).toHaveAttribute('data-away', 'true', { timeout: 60_000 })
  await expect(face).toHaveAttribute('data-away', 'true')
  await expect(room.getByTestId('friend-away')).toBeVisible()
  await room.getByTestId('bots-input').fill('Is the miter saw free tomorrow?')
  await room.getByTestId('bots-input').press('Enter')
  await expect(thread.getByTestId('room-state')).toHaveCount(1)
  await expect(head).toHaveAttribute('data-state', 'idle')
  await writeFile(`${SHOTS}A1-3-away.png`, await windowPng(shop.app, shop.list))
  await writeFile(`${SHOTS}A1-4-list-section.png`, await windowPng(shop.app, shop.list.getByTestId('list-section-friend')))
})
