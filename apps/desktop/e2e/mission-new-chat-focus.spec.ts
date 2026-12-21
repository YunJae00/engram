import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { closeTestApp } from './navigation.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'
import { initVault } from 'core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let list: Page
let ids: string[]

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-new-chat-focus-vault-'))
  await initVault(vault, { git: false })
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: await mkdtemp(join(TMP, 'e2e-new-chat-focus-userdata-')),
      ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
    },
  })
  list = await listWindow(app)
  await expect.poll(() => list.evaluate(() => window.engram.botsList().then(() => true).catch(() => false))).toBe(true)
  ids = await list.evaluate(async () => {
    const ids: string[] = []
    for (const name of ['Research scout', 'Release planning']) ids.push((await window.engram.botCreate({ name, purpose: '' })).id)
    return ids
  })
})

test.afterAll(async () => { await closeTestApp(app) })

test('a new chat made with + shows its room in the main window and takes the keyboard in its name field, then the composer once named, another room window keeps its draft, and a click in the composer returns focus; no pane grid exists', async () => {
  const other = await roomWindow(app, ids[0]!)
  for (const one of [list, other]) {
    for (const count of [1, 2, 4]) await expect(one.getByTestId(`mission-layout-${count}`)).toHaveCount(0)
    await expect(one.getByTestId('mission-add-menu')).toHaveCount(0)
  }
  const otherInput = other.getByTestId('bots-input')
  await otherInput.fill('Keep this draft')

  await list.getByTestId('list-plus').click()
  const count = app.windows().length, known = await list.evaluate(async () => (await window.engram.botsList()).map(bot => bot.id))
  await list.getByTestId('list-new-bot').click()
  await expect.poll(() => list.evaluate(async () => (await window.engram.botsList()).length)).toBe(known.length + 1)
  const fresh = await shownRoom(list, await list.evaluate(async known => (await window.engram.botsList()).find(bot => !known.includes(bot.id))!.id, known))
  await expect(fresh.getByTestId('room-view')).toBeVisible()
  expect(app.windows()).toHaveLength(count)
  await list.setViewportSize({ width: 1600, height: 900 })
  const input = fresh.getByTestId('bots-input'), name = fresh.getByTestId('room-head').getByTestId('bot-name-field')
  await expect(input).toHaveValue('')
  await expect(name).toBeFocused()
  await list.keyboard.type('Scout')
  await expect(name).toHaveValue('Scout')
  await list.keyboard.press('Enter')
  await expect(fresh.getByTestId('room-head').locator('.room-chip')).toHaveText('Scout')
  await expect(input).toBeFocused()
  await list.keyboard.type('hello')
  await expect(input).toHaveValue('hello')

  await fresh.getByTestId('bot-empty').click()
  await expect(input).not.toBeFocused()
  await input.click()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('hello')

  await expect(otherInput).toHaveValue('Keep this draft')
  expect(await roomWindow(app, ids[0]!)).toBe(other)
  await expect(otherInput).toHaveValue('Keep this draft')
  await expect(input).toHaveValue('hello')
})
