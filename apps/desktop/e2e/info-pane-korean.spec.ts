import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowPng, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const PARENTHESISED = ['이(가)', '을(를)', '은(는)', '과(와)', '(으)로']
let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test('no details pane: the bot name shows in its list row, room head and empty thread, and neither uses a parenthesised Korean particle', async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-info-pane-ko-')), profile = await mkdtemp(join(TMP, 'e2e-info-pane-ko-profile-'))
  dirs.push(vault, profile)
  await seedVisualVault(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  await expect(list.getByTestId('list-settings')).toHaveAttribute('aria-label', '설정')
  const ids = await list.evaluate(async () => Promise.all(['리서치', '아침 날씨'].map(async name => (await window.engram.botCreate({ name, purpose: '' })).id)))

  for (const [i, name] of ['리서치', '아침 날씨'].entries()) {
    const row = list.getByTestId(`list-row-${ids[i]}`)
    await expect(row.locator('.list-row-name')).toHaveText(name)
    const page = await roomWindow(app, ids[i])
    await windowSize(app, page, 1280, 800)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.getByTestId('bots-title-pill')).toHaveCount(0)
    await expect(page.getByTestId('bot-info-pane')).toHaveCount(0)
    await expect(page.getByTestId('bots-memory')).toHaveCount(0)
    await expect(page.locator('[data-testid="bot-empty"] h2')).toHaveText(name)
    await expect(page.getByTestId('room-head').locator('strong')).toHaveText(name)
    await expect(page.locator('[data-testid="room-view"] [data-testid="bots-input"]')).toHaveAttribute('placeholder', /[\uac00-\ud7a3]/)
    const text = `${await page.getByTestId('bot-empty').innerText()}\n${await page.getByTestId('room-head').innerText()}\n${await row.innerText()}`
    expect(text, `PARTICLE ${name}: ${text}`).toContain(name)
    for (const form of PARENTHESISED) expect(text, `PARTICLE ${name}: '${form}' in ${text}`).not.toContain(form)
    await test.info().attach(`empty-thread-${i}.png`, { body: await windowPng(app, page), contentType: 'image/png' })
  }
})
