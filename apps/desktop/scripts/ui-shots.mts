import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, keepFriend, resetBotsToV2 } from 'core'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listWindow, roomWindow } from '../e2e/room-window.mjs'
import { pngFrame } from '../../../scripts/verify-scenarios/lib/frame-fixture.mjs'

type Turn = { role: 'user' | 'assistant'; text: string; progress?: boolean }
type Fixture = { name: string; turns: Turn[]; frame?: string; ask?: string; friend?: string; state?: string }

const DESKTOP = fileURLToPath(new URL('..', import.meta.url))
const FIXTURES = join(DESKTOP, 'e2e/fixtures/ui-shots')
const out = resolve(process.argv[2] ?? join(DESKTOP, '../../tmp/ui-shots'))
const SIZES = [['wide', 1040, 720], ['narrow', 440, 680]] as const
const THEMES = ['light', 'dark'] as const

const fixtures = new Map<string, Fixture>()
for (const file of (await readdir(FIXTURES)).filter(one => one.endsWith('.json')).sort()) fixtures.set(basename(file, '.json'), JSON.parse(await readFile(join(FIXTURES, file), 'utf8')) as Fixture)

await mkdir(out, { recursive: true })
const tmp = await mkdtemp(join(out, 'run-'))
const vault = join(tmp, 'vault')
const paths = await initVault(vault, { git: false })
await resetBotsToV2(paths)
const userData = join(tmp, 'profile')
await mkdir(userData, { recursive: true })
await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'ko', theme: 'light', onboarded: true, name: '윤재' }))

const rooms = new Map<string, string>()
const started = Date.now() - 40 * 60_000
for (const [id, fixture] of fixtures) {
  let room: string
  if (fixture.friend) {
    const friend = await keepFriend(paths, { key: randomBytes(32).toString('base64url'), bot: fixture.name, owner: fixture.friend }, 'active')
    if ('refused' in friend) throw new Error(friend.refused)
    room = `friend-${friend.id.slice(0, 16)}`
  } else room = (await createBot(paths, { name: fixture.name, purpose: '' })).id
  rooms.set(id, room)
  let at = started
  for (const turn of fixture.turns) await appendBotTurn(paths, room, { ...turn, at: new Date(at += 4_000).toISOString() })
  if (fixture.state) await appendBotTurn(paths, room, { role: 'assistant', text: '', progress: true, work: [fixture.state], at: new Date(at += 1_000).toISOString() })
}

const app: ElectronApplication = await electron.launch({
  args: [join(DESKTOP, 'out/main/index.js'), '--no-sandbox'],
  env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_ENGINE: 'mock', ENGRAM_TEST_HANG_CHAT: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1' },
})

async function size(page: Page, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [url, w, h]) => {
    const win = BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!
    win.setMinimumSize(320, 320)
    win.setContentSize(w, h)
  }, [page.url(), width, height] as const)
  await page.waitForFunction(([w, h]) => window.innerWidth === w && window.innerHeight === h, [width, height] as const)
}

async function shoot(page: Page, name: string, sizes: readonly (typeof SIZES)[number][] = SIZES): Promise<void> {
  for (const [label, width, height] of sizes) {
    await size(page, width, height)
    for (const theme of THEMES) {
      await page.evaluate(one => { document.documentElement.dataset['theme'] = one }, theme)
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(350)
      const png = await app.evaluate(async ({ BrowserWindow }, url) => (await BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'), page.url())
      await writeFile(join(out, `${name}-${label}-${theme}.png`), Buffer.from(png, 'base64'))
    }
  }
}

const open = async (id: string): Promise<Page> => {
  const page = await roomWindow(app, rooms.get(id)!)
  await page.locator('#boot').waitFor({ state: 'detached' })
  await page.getByTestId('bots-input').waitFor()
  return page
}

try {
  for (const [id, name] of [['weather-table', 'room-weather-table'], ['long-markdown', 'room-long-markdown'], ['code', 'room-code'], ['interim-captions', 'room-interim-captions'], ['empty', 'room-empty'], ['friend', 'room-friend']] as const) await shoot(await open(id), name)

  const flights = await open('flight-table'), lane = `bot-${rooms.get('flight-table')!}`, frame = pngFrame({ width: 1280, height: 800 })
  const address = `https://${fixtures.get('flight-table')!.frame}/osaka`
  await app.evaluate(({ BrowserWindow }, events) => { for (const win of BrowserWindow.getAllWindows()) for (const event of events) win.webContents.send('engram:event', event) }, [
    { type: 'bot:working', channel: lane, working: true },
    { type: 'bot:step', channel: lane, line: 'read_open_page: flights' },
    { type: 'agent:live', on: true, url: address, lane },
    { type: 'agent:frame', lane, url: address, data: frame.data, width: frame.width, height: frame.height },
    { type: 'bot:working', channel: lane, working: false },
  ])
  await flights.waitForTimeout(1500)
  await shoot(flights, 'room-flight-table')

  const typing = await open('typing')
  await typing.getByTestId('bots-input').fill(fixtures.get('typing')!.ask!)
  await typing.getByTestId('bots-input').press('Enter')
  await typing.getByTestId('bots-typing').waitFor()
  await shoot(typing, 'room-typing')

  const composer = await open('code')
  await composer.getByTestId('bots-input').fill('이 코드에서 확장자를 png로도 받게 바꾸고,\n같은 이름이 있으면 뒤에 번호를 붙여서 저장해줘.\n그리고 바꾸기 전 이름을 따로 적어 둘 수 있을까?')
  await shoot(composer, 'composer-multiline')
  await composer.getByTestId('bots-input-files').setInputFiles([
    { name: '거실 조명.png', mimeType: 'image/png', buffer: Buffer.from(pngFrame({ width: 320, height: 240 }).data, 'base64') },
    { name: '3월 견적서.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') },
  ])
  await composer.getByTestId('chat-file-card').nth(1).waitFor()
  await shoot(composer, 'composer-attachments')

  const list = await listWindow(app)
  await shoot(list, 'list', [SIZES[1]])
  await list.locator('.list-row-face').first().click()
  await list.getByTestId('profile-chat').waitFor()
  await shoot(list, 'list-profile', [SIZES[1]])
  await list.keyboard.press('Escape')
  await list.locator('.list-row[data-kind=friend], .list-row').last().scrollIntoViewIfNeeded()
  await shoot(list, 'list-friend', [SIZES[1]])
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-add-friend').click()
  await list.getByTestId('add-friend-sheet').waitFor()
  await shoot(list, 'list-add-friend', [SIZES[1]])
  await list.keyboard.press('Escape')
  await list.getByTestId('list-settings').click()
  await list.locator('.settings-loaded').waitFor()
  await shoot(list, 'settings')
} finally {
  await app.close()
}
console.log(out)
