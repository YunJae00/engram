import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault, loadBots, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { NO_ERROR, visibleRows } from './peer-world.js'

const TMP = join(fileURLToPath(new URL('../../../tmp', import.meta.url)))
const MAIN = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const APPS = [{ name: 'Ledger', controls: [{ name: 'Total', type: 'Edit', set: true }, { name: 'Send', type: 'Button', press: true }] }]
const PLAN = { say: null, vision: false, done: false, actions: [
  { do: 'set', id: 'c1', name: null, role: null, text: '42', reader: 'app', key: null, app: null },
  { do: 'press', id: null, name: 'Send', role: 'Button', text: null, reader: null, key: null, app: null },
] }
const ASK = '장부 앱 합계 칸에 42 넣고 보내줘'
const FIRST = '장부 앱 합계부터 넣을게요.'
const CARD = 'Ledger에서 보내기(Enter)를 진행할까요? 보낼 내용: “42”'

let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function launch(answer: string): Promise<{ room: ReturnType<Page['locator']>; hud: () => Page | undefined }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-hud-')), profile = await mkdtemp(join(TMP, 'e2e-hud-profile-')), mock = await mkdtemp(join(TMP, 'e2e-hud-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: { [lead.name]: [[{ say: FIRST }, { tool: 'use_app', args: { app: 'Ledger', goal: ASK } }, { say: answer }]] } }))
  await writeFile(join(mock, 'default.json'), JSON.stringify(PLAN))
  const desk = join(mock, 'desk.apps')
  await writeFile(desk, JSON.stringify(APPS))
  app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_TEST_DESK: desk,
    ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const opened = app
  const list = await listWindow(app)
  const room = list.locator('[data-testid=main-room]')
  await expect(room.getByTestId('bots-input')).toBeVisible()
  await room.getByTestId('bots-input').fill(ASK)
  await room.getByTestId('bots-input').press('Enter')
  return { room, hud: () => opened.windows().find(win => !win.isClosed() && win.url().endsWith('#overlay-hud')) }
}

test('the open send card shows beside the pointer with the room card\'s words, and answering it in the room closes it', async () => {
  const { room, hud } = await launch('합계는 넣었고, 보내기는 거절하셔서 안 보냈어요.')
  await expect(room.getByTestId('task-approvals')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => !!hud(), { timeout: 15_000 }).toBe(true)
  const bubble = hud()!.getByTestId('desk-hud')
  await expect(bubble).toHaveAttribute('data-kind', 'confirm')
  await expect(bubble).toContainText(CARD)
  await expect(bubble.locator('button')).toHaveText(['취소', '허용'])
  await room.getByTestId('task-approvals').locator('button.secondary').first().click()
  await expect.poll(() => !!hud(), { timeout: 15_000 }).toBe(false)
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${ASK}`, `봇:${FIRST}`, `결정:${CARD} · 거절함`, '봇:합계는 넣었고, 보내기는 거절하셔서 안 보냈어요.'])
})

test('허용 clicked beside the pointer answers the same card: the room row reads allowed and the bubble is gone', async () => {
  const answer = '합계 42를 넣고 보냈어요.'
  const { room, hud } = await launch(answer)
  await expect(room.getByTestId('task-approvals')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => !!hud(), { timeout: 15_000 }).toBe(true)
  await hud()!.getByTestId('hud-allow').click()
  await expect.poll(() => !!hud(), { timeout: 15_000 }).toBe(false)
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${ASK}`, `봇:${FIRST}`, `결정:${CARD} · 허용함`, `봇:${answer}`])
  await expect(room.locator('.bubble-msg.assistant')).toHaveCount(2)
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
  await expect(room.locator('[role=alert]')).toHaveCount(0)
})
