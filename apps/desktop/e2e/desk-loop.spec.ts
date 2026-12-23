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
const APPS = [{ name: 'Orders', controls: [{ name: 'Note', type: 'TextArea', set: true }, { name: 'Send', type: 'Button', press: true }] }]
const PLAN = { say: null, vision: false, done: false, actions: [
  { do: 'set', id: 'c1', name: null, role: null, text: 'two boxes', reader: 'app', key: null, app: null },
  { do: 'press', id: null, name: 'Send', role: 'Button', text: null, reader: null, key: null, app: null },
] }

const THREADS = {
  en: { ask: 'Put two boxes in the Orders note and send it', first: 'Opening Orders to fill in the note.', answer: 'I filled in the note, but did not send it because you declined.', card: 'Send in Orders? This sends: “two boxes”', fate: 'Declined' },
  ko: { ask: '주문 앱 메모에 두 상자 넣고 보내줘', first: '주문 앱 메모부터 채울게요.', answer: '메모는 채웠고, 보내기는 거절하셔서 안 보냈어요.', card: 'Orders에서 보내기(Enter)를 진행할까요? 보낼 내용: “two boxes”', fate: '거절함' },
}

let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

for (const [lang, thread] of Object.entries(THREADS)) {
  test(`an app task in a ${lang} thread shows one first bubble, the send card it raised, one answer card and no banner`, async () => {
    await mkdir(TMP, { recursive: true })
    const vault = await mkdtemp(join(TMP, 'e2e-desk-')), profile = await mkdtemp(join(TMP, 'e2e-desk-profile-')), mock = await mkdtemp(join(TMP, 'e2e-desk-mock-'))
    dirs.push(vault, profile, mock)
    const paths = await initVault(vault, { git: false })
    await resetBotsToV2(paths)
    const lead = (await loadBots(paths)).find(bot => bot.primary)
    if (!lead) throw new Error('a primary bot is seeded')
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: lang }))
    await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: { [lead.name]: [[{ say: thread.first }, { tool: 'use_app', args: { app: 'Orders', goal: thread.ask } }, { say: thread.answer }]] } }))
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
    await room.getByTestId('bots-input').fill(thread.ask)
    await room.getByTestId('bots-input').press('Enter')
    const card = room.getByTestId('task-approvals')
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => visibleRows(room)).toEqual([`나:${thread.ask}`, `봇:${thread.first}`, `카드:${thread.card}`])
    await card.locator('button.secondary').first().click()
    await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${thread.ask}`, `봇:${thread.first}`, `결정:${thread.card} · ${thread.fate}`, `봇:${thread.answer}`])
    await expect(room.locator('.bubble-msg.assistant')).toHaveCount(2)
    await expect(room.locator(NO_ERROR)).toHaveCount(0)
    await expect(room.locator('[role=alert]')).toHaveCount(0)
  })
}
