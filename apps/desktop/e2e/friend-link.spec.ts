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

async function launch(name: string): Promise<{ page: Page; paths: VaultPaths; bot: string }> {
  await mkdir(TMP, { recursive: true })
  const root = await mkdtemp(join(TMP, `e2e-friend-${name}-`)), mock = await mkdtemp(join(TMP, `e2e-friend-mock-${name}-`))
  await writeFile(join(mock, 'BOT-STEP.json'), '{"tool":"friend","args":{{task}}}')
  await writeFile(join(mock, 'BOT-ANSWER.md'), '{{done}}')
  await writeFile(join(mock, 'default.md'), '네.')
  const paths = await initVault(root, { git: false })
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: await mkdtemp(join(TMP, `e2e-friend-userdata-${name}-`)), ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1', ENGRAM_FRIEND_LOOPBACK: '1' },
  })
  apps.push(app)
  const page = await app.firstWindow()
  await expect(page.getByTestId('shell')).toBeVisible()
  await openActivity(page, 'bots')
  await createBotFromPlus(page, name)
  const bot = (await loadBots(paths)).find(one => one.name === name)!.id
  return { page, paths, bot }
}

async function say(side: Awaited<ReturnType<typeof launch>>, args: Record<string, unknown>): Promise<string[]> {
  const before = (await readBotTranscript(side.paths, side.bot, 200)).length
  const composer = side.page.getByTestId('bots-view').getByTestId('bots-input')
  await composer.fill(JSON.stringify(args))
  await composer.press('Enter')
  let links: string[] = []
  await expect.poll(async () => {
    const turns = await readBotTranscript(side.paths, side.bot, 200)
    const answer = turns.slice(before).reverse().find(turn => turn.role === 'assistant')?.text ?? ''
    links = answer.match(LINK) ?? []
    return answer.length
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
})
