import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { createBot, createTask, initVault, loadBots, resetBotsToV2, updateTask } from 'core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const TEAM_IDS = ['sidebar-team', 'sidebar-team-toggle', 'sidebar-team-lead', 'team-card', 'team-summary']
let app: ElectronApplication | undefined
test.afterEach(async () => { await closeTestApp(app); app = undefined })

test('a bot running a team is one row in the list; its leads are not rows and no team tree shows in the list or its room', async () => {
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, 'e2e-list-team-'))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  const botId = (await createBot(paths, { name: 'Team fixture' })).id
  const task = await createTask(paths, 'Plan the offsite', botId)
  const lead = (id: string, role: string, state: 'working' | 'done', parentId: string | null = null) => ({ id, parentId, depth: parentId ? 2 : 1, role, brief: role, state, sessionKey: `s-${id}`, hiredAt: new Date().toISOString() })
  await updateTask(paths, task.id, t => { t.state = 'waiting'; t.question = 'Which city?'; t.team = { members: [lead('m1', 'Venue lead', 'working'), lead('m2', 'Venue helper', 'working', 'm1'), lead('m3', 'Budget lead', 'done')], hires: 3, maxHires: 8, maxDepth: 3, big: false } })
  const heroId = (await loadBots(paths)).find(bot => bot.primary)!.id
  expect(heroId).not.toBe(botId)
  const heroTask = await createTask(paths, 'Plan the launch', heroId)
  await updateTask(paths, heroTask.id, t => { t.state = 'waiting'; t.question = 'Which day?'; t.team = { members: [lead('h1', 'Launch lead', 'working')], hires: 1, maxHires: 8, maxDepth: 3, big: false } })
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'e2e-list-team-data-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1' } })
  const list = await listWindow(app)
  const mine = list.getByTestId('list-section-mine')
  await expect(mine.getByTestId(`list-row-${botId}`)).toHaveCount(1)
  await expect(mine.getByTestId(`list-row-${heroId}`)).toHaveCount(1)
  await expect(mine.locator('.list-row')).toHaveCount(2)
  for (const role of ['Venue lead', 'Venue helper', 'Budget lead', 'Launch lead']) await expect(list.getByText(role)).toHaveCount(0)
  for (const id of TEAM_IDS) await expect(list.getByTestId(id)).toHaveCount(0)
  for (const room of [await roomWindow(app, botId), await roomWindow(app, heroId)]) {
    await expect(room.getByTestId('bots-input')).toBeVisible()
    for (const id of TEAM_IDS) await expect(room.getByTestId(id)).toHaveCount(0)
  }
  const tasks = await list.evaluate(() => window.engram.tasksList())
  expect(tasks.map(one => [one.goal, one.botId, one.state]).sort()).toEqual([['Plan the launch', heroId, 'waiting'], ['Plan the offsite', botId, 'waiting']])
})

test('a team that has ended leaves no line under the list row and no strip in the room', async () => {
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, 'e2e-list-team-ended-'))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  const botId = (await createBot(paths, { name: 'Launch fixture' })).id
  const task = await createTask(paths, '신제품 출시 준비', botId)
  const lead = (id: string, role: string) => ({ id, parentId: null, depth: 1, role, brief: role, state: 'released' as const, result: '끝냈어요', sessionKey: `s-${id}`, hiredAt: new Date().toISOString() })
  await updateTask(paths, task.id, t => { t.state = 'failed'; t.team = { members: [lead('m1', '시장조사 팀장'), lead('m2', '마케팅 팀장')], hires: 2, maxHires: 8, maxDepth: 3, big: false } })
  const next = await createTask(paths, '이어서 해줘', botId)
  await updateTask(paths, next.id, t => { t.state = 'done'; t.result = '끝' })
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'e2e-list-team-ended-data-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1' } })
  const list = await listWindow(app)
  const row = list.getByTestId(`list-row-${botId}`)
  await expect(row, 'the bot row is there').toBeVisible()
  for (const role of ['시장조사 팀장', '마케팅 팀장']) await expect(list.getByText(role), 'ENDED-TEAM leaves no line under the bot row').toHaveCount(0)
  for (const id of TEAM_IDS) await expect(list.getByTestId(id)).toHaveCount(0)
  const room = await roomWindow(app, botId)
  await expect(room.getByTestId('bots-input'), 'the chat is open').toBeVisible()
  for (const id of TEAM_IDS) await expect(room.getByTestId(id), 'ENDED-TEAM leaves no strip in the chat').toHaveCount(0)
  for (const role of ['시장조사 팀장', '마케팅 팀장']) await expect(room.getByText(role)).toHaveCount(0)
})
