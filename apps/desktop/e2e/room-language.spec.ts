import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { initVault, loadBots, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { NO_ERROR, visibleRows } from './peer-world.js'

const TMP = join(fileURLToPath(new URL('../../../tmp', import.meta.url)))
const MAIN = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const APPS = [{ name: 'Ledger', controls: [{ name: 'Memo', type: 'TextArea', set: true }, { name: 'Send', type: 'Button', press: true }] }]
const PLAN = { say: null, vision: false, done: false, actions: [
  { do: 'set', id: 'c1', name: null, role: null, text: 'nine crates', reader: 'app', key: null, app: null },
  { do: 'press', id: null, name: 'Send', role: 'Button', text: null, reader: null, key: null, app: null },
] }
const ASK = '장부 앱 메모에 아홉 상자 적고 보내줘'
const FIRST = 'Opening the Ledger app to write the memo first.'
const ANSWER = '메모는 적었고, 보내기는 거절하셔서 안 보냈어요.'
const CARD = 'Ledger에서 보내기(Enter)를 진행할까요? 보낼 내용: “nine crates”'

let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test('a sentence before a tool call that is not in the room\'s language is never a bubble', async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-lang-')), profile = await mkdtemp(join(TMP, 'e2e-lang-profile-')), mock = await mkdtemp(join(TMP, 'e2e-lang-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (!lead) throw new Error('a primary bot is seeded')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: { [lead.name]: [[{ say: FIRST }, { tool: 'use_app', args: { app: 'Ledger', goal: ASK } }, { say: ANSWER }]] } }))
  await writeFile(join(mock, 'default.json'), JSON.stringify(PLAN))
  const desk = join(mock, 'desk.apps')
  await writeFile(desk, JSON.stringify(APPS))
  app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_TEST_DESK: desk,
    ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(app)
  const room = list.locator('[data-testid=main-room]')
  await expect(room.getByTestId('bots-input')).toBeVisible()
  await room.getByTestId('bots-input').fill(ASK)
  await room.getByTestId('bots-input').press('Enter')
  const card = room.getByTestId('task-approvals')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => visibleRows(room)).toEqual([`나:${ASK}`, `카드:${CARD}`])
  await card.locator('button.secondary').first().click()
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${ASK}`, `결정:${CARD} · 거절함`, `봇:${ANSWER}`])
  await expect(room.locator('.bubble-msg.assistant')).toHaveCount(1)
  await expect(room.getByText(FIRST)).toHaveCount(0)
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
  await expect(room.locator('[role=alert]')).toHaveCount(0)
})
