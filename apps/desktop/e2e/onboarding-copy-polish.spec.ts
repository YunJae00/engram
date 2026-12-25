import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { closeTestApp, characterArt, windowPng, windowSize } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const SHOTS = join(REPO_TMP, 'onboarding-copy-polish')

let app: ElectronApplication
let page: Page
let vaultRoot: string
let mockDir: string
let userData: string

async function screenshot(name: string) {
  await windowPng(app, page)
  await page.waitForTimeout(300)
  await writeFile(join(SHOTS, name), await windowPng(app, page))
}

async function signIn() {
  await app.evaluate(({ ipcMain, BrowserWindow }, dir) => {
    process.env['ENGRAM_ENGINE'] = 'mock'; process.env['ENGRAM_MOCK_DIR'] = dir
    ipcMain.removeHandler('engines:states'); ipcMain.handle('engines:states', () => [{ id: 'claude', installed: true, loggedIn: true }])
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:detected' })
  }, mockDir)
  await expect(page.getByTestId('onboard-brain-claude')).toBeVisible()
}

async function expectFits(selectors: string[]) {
  const report = await page.evaluate(parts => {
    const card = document.querySelector('.onboard-card')!.getBoundingClientRect()
    const boxes = parts.map(selector => {
      const element = document.querySelector<HTMLElement>(selector)!
      const box = element.getBoundingClientRect()
      return { selector, clipped: element.scrollWidth > element.clientWidth, inside: box.left >= card.left - 0.5 && box.right <= card.right + 0.5 && box.top >= card.top - 0.5 && box.bottom <= card.bottom + 0.5 }
    })
    const cardElement = document.querySelector<HTMLElement>('.onboard-card')!
    const heading = document.querySelector<HTMLElement>('.onboard-card h1')!
    return { boxes, cardOverflow: cardElement.scrollWidth > cardElement.clientWidth, headingLines: heading.getBoundingClientRect().height / parseFloat(getComputedStyle(heading).lineHeight) }
  }, selectors)
  for (const part of report.boxes) expect(part, part.selector).toEqual({ selector: part.selector, clipped: false, inside: true })
  expect(report.cardOverflow).toBe(false)
  expect(report.headingLines).toBeLessThanOrEqual(2.05)
}

async function launch(uiLanguage: 'en' | 'ko' = 'en') {
  await mkdir(SHOTS, { recursive: true })
  userData = await mkdtemp(join(REPO_TMP, 'e2e-home-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage }))
  mockDir = join(userData, 'mock')
  await mkdir(mockDir); await writeFile(join(mockDir, 'default.txt'), 'OK')
  vaultRoot = join(await mkdtemp(join(REPO_TMP, 'e2e-copy-')), '작업 공간', 'Openus')
  app = await electron.launch({
    timeout: 90000,
    args: [MAIN_ENTRY, '--no-sandbox'],
    env: {
      ...process.env,
      ENGRAM_VAULT: '',
      ENGRAM_USERDATA: userData,
      ENGRAM_ONBOARD_ROOT: vaultRoot,
      ENGRAM_NO_GIT: '1',
      ENGRAM_NO_AUTOTIDY: '1',
      ENGRAM_ENGINE: 'none',
      ENGRAM_HIDDEN: '1',
      ENGRAM_BROWSER_EXTERNAL: '0',
    },
  })
  page = await listWindow(app, 90000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('onboard-step-1')).toBeVisible()
}

test.beforeEach(async () => { await launch(test.info().tags.includes('@ko') ? 'ko' : 'en') })

test.afterEach(async () => {
  await closeTestApp(app)
})

test('both steps use concise, consistent copy out of two', async () => {
  await expect(page.getByRole('heading', { name: 'Connect your AI', exact: true })).toBeVisible()
  await expect(page.getByTestId('onboard-ai-next')).toHaveText('Continue')
  await expect(page.locator('.onboard-lead')).toHaveText('Sign in once to the AI that writes your answers.')
  await expect(page.locator('.onboard-head')).toHaveText('')
  await characterArt(page.locator('.onboard-head .avatar'))
  await expect(page.getByTestId('onboard-dots')).toHaveAttribute('data-step', '1')
  await expect(page.getByTestId('onboard-dots').locator('[data-on]')).toHaveCount(1)
  await expect(page.getByTestId('onboard-dots')).toHaveAttribute('aria-label', 'Step 1 of 2')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await signIn()
  await page.getByTestId('onboard-ai-next').click()
  await expect(page.getByRole('heading', { name: 'What should we call you?', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Your name', exact: true })).toBeVisible()
  await expect(page.getByTestId('onboard-finish')).toHaveText('Start Openus')
  await expect(page.locator('.onboard-lead')).toHaveText('Your bots will call you by this name.')
  await expect(page.locator('.onboard-head')).toHaveText('')
  await expect(page.getByTestId('onboard-dots')).toHaveAttribute('data-step', '2')
  await expect(page.getByTestId('onboard-dots').locator('[data-on]')).toHaveCount(1)
  await expect(page.getByTestId('onboard-dots')).toHaveAttribute('aria-label', 'Step 2 of 2')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByTestId('onboard-step-1')).toBeVisible()
})

test('setup never asks for a folder and keeps the suggested one, even with a non-ASCII path', async () => {
  for (const id of ['vault-root-input', 'onboard-next']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Browse for workspace folder', exact: true })).toHaveCount(0)
  await signIn()
  await page.getByTestId('onboard-ai-next').click()
  for (const id of ['vault-root-input', 'onboard-next']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Browse for workspace folder', exact: true })).toHaveCount(0)
  await page.getByTestId('onboard-name').fill('Yunjae')
  await page.getByTestId('onboard-finish').click()
  await expect(page.getByTestId('list-window')).toBeVisible({ timeout: 60000 })
  await access(join(vaultRoot, 'workspace', 'AGENTS.md'))
})

test('a default folder that cannot be made does not stop setup: it goes on in a folder under the app\'s own data', async () => {
  const blocked = join(userData, 'blocked')
  await writeFile(blocked, 'x')
  await app.evaluate((_electron, root) => { process.env['ENGRAM_ONBOARD_ROOT'] = root }, join(blocked, 'Openus'))
  await signIn()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByTestId('onboard-ai-next').click()
  await page.getByTestId('onboard-name').fill('Yunjae')
  await page.getByTestId('onboard-finish').click()
  await expect(page.getByTestId('list-window')).toBeVisible({ timeout: 60000 })
  await access(join(userData, 'Openus', 'workspace', 'AGENTS.md'))
})

test('both steps fit without clipping at normal and narrow sizes', async () => {
  await signIn()
  for (const [width, height] of [[900, 700], [400, 640]] as const) {
    await windowSize(app, page, width, height)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
      await expect(page.getByTestId('onboard-step-1')).toBeVisible()
      await expectFits(['.onboard-card h1', '.onboard-lead', '[data-testid=onboard-ai-next]', '[data-testid=onboard-dots]'])
      await expect(page.getByTestId('onboard-ai-next')).toBeInViewport()
      await screenshot(`connect-${width}x${height}-${theme}.png`)
      await page.getByTestId('onboard-ai-next').click()
      await expectFits(['.onboard-card h1', '.onboard-lead', '[data-testid=onboard-finish]', '[data-testid=onboard-dots]'])
      expect((await page.getByTestId('onboard-name').boundingBox())!.width).toBeGreaterThan(120)
      await expect(page.getByTestId('onboard-finish')).toBeInViewport()
      await screenshot(`name-${width}x${height}-${theme}.png`)
      await page.getByRole('button', { name: 'Back', exact: true }).click()
    }
  }
})

test('a Korean UI shows Korean onboarding chrome on both steps', { tag: '@ko' }, async () => {
  const leftovers = () => page.getByTestId('onboarding').evaluate(root => [...root.querySelectorAll('*')].flatMap(el => {
    const own = [...el.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent ?? '').join(' ')
    return [own, el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? '']
  }).filter(text => /[A-Za-z]{3,}/.test(text.replace(/Openus|Claude|ChatGPT/g, ''))))
  await expect(page.getByRole('heading', { name: 'AI 연결하기', exact: true })).toBeVisible()
  await expect(page.getByTestId('onboard-ai-next')).toHaveText('계속')
  await expect(page.locator('.onboard-lead')).toHaveText('답을 만들 AI에 한 번만 로그인하면 돼요.')
  await expect(page.getByTestId('onboard-dots')).toHaveAttribute('aria-label', '두 단계 중 1번째')
  await signIn()
  await expect(page.getByTestId('onboard-brain-claude')).toHaveText('로그인됨')
  expect(await leftovers()).toEqual([])
  await page.getByTestId('onboard-ai-next').click()
  await expect(page.getByRole('heading', { name: '어떻게 불러 드릴까요?', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '이름', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '뒤로', exact: true })).toBeVisible()
  await expect(page.getByTestId('onboard-finish')).toHaveText('Openus 시작하기')
  await expect(page.locator('.onboard-lead')).toHaveText('봇들이 이 이름으로 불러요.')
  await expect(page.getByTestId('onboard-dots')).toHaveAttribute('aria-label', '두 단계 중 2번째')
  expect(await leftovers()).toEqual([])
})
