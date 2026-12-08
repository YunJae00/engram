import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { openSettings } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { addRoutine, createCard, createNote, initVault, parseNote, type VaultPaths } from 'core'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))

let app: ElectronApplication
let page: Page
let room: Page
let paths: VaultPaths

async function frontOf(id: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readFile(join(paths.notes, `${id}.md`), 'utf8')
    return parseNote(raw).front as unknown as Record<string, unknown>
  } catch {
    return null
  }
}

const palette = (shown: Page) => shown.locator('[cmdk-root], [data-testid="palette-input"]')
const menus = (shown: Page) => shown.locator('.sidebar-organize-menu, .sidebar-menu, [role="menu"], [role="dialog"][aria-label^="Options for"]')
const GONE = ['app-sidebar', 'topbar', 'engram-menu-button', 'engram-menu', 'sky-view', 'brain-graph', 'list-view', 'note-sheet', 'note-editor', 'review-sheet', 'inbox-overlay', 'diagnostics-view', 'connect-banner']
const windows = () => [page, room]

test.beforeAll(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  const root = await mkdtemp(join(REPO_TMP, 'e2e-'))
  paths = await initVault(root, { git: false })
  await createNote(paths, { id: 'n-hello-0001', body: '# Hello note\n\nThe very first note.' })
  await createNote(paths, { id: 'n-rule-0001', body: '# Deploy day\n\nWe deploy on Tuesdays.' })
  await createCard(paths, {
    cardType: 'supersede',
    targets: ['n-rule-0001'],
    rationale: 'Deploy day moved to Friday',
    proposed: '# Deploy day\n\nWe deploy on Fridays.',
  })
  await createNote(paths, {
    id: 'n-kick-0001',
    body: '# Kickoff\n\nProject kickoff meeting.',
    happened_at: '2026-02-01',
    timeline: 'pinned',
  })
  await createNote(paths, {
    id: 'n-ship-0001',
    body: '# First ship\n\nv0 went out.',
    happened_at: '2026-03-01',
    timeline: 'pinned',
  })
  await createNote(paths, { id: 'n-mid-0001', body: '# Midpoint check\n\nSomewhere between kickoff and ship.' })
  await createNote(paths, { id: 'n-ref-0001', body: '# Style guide\n\nTimeless reference material.' })
  await createNote(paths, { id: 'n-argo-0001', body: '# Argo redesign\n\nThe umbrella decision.' })
  await createNote(paths, { id: 'n-argo-0002', body: '# Argo palette\n\nColor decisions.', derived_from: ['n-argo-0001'] })
  await createNote(paths, { id: 'n-argo-0003', body: '# Argo typography\n\nType decisions.', derived_from: ['n-argo-0001'] })
  await mkdir(paths.views, { recursive: true })
  await writeFile(join(paths.views, 'digest-2026-07-12.md'), '# Weekly digest\n\n## What accumulated\n\n- pricing notes.\n', 'utf8')

  app = await electron.launch({
    args: [MAIN_ENTRY, '--no-sandbox'],
    env: {
      ...process.env,
      ENGRAM_VAULT: root,
      ENGRAM_USERDATA: await mkdtemp(join(REPO_TMP, 'e2e-shell-userdata-')),
      ENGRAM_NO_GIT: '1',
      ENGRAM_NO_AUTOTIDY: '1',
      ENGRAM_ENGINE: 'none',
      ENGRAM_HIDDEN: '1',
    },
  })
  page = await listWindow(app)
  room = await roomWindow(app)
  page.on('pageerror', (err) => console.error('[renderer pageerror]', err))
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[renderer console.error]', msg.text())
  })
})

test.afterAll(async () => {
  await app?.close()
})

async function closeSettings() {
  await page.getByTestId('settings-view').getByRole('button', { name: 'Close settings', exact: true }).click()
  await expect(page.getByTestId('settings-view')).toHaveCount(0)
}

test('boots into the list window and opens the lead in its own room window', async () => {
  await expect(page.getByTestId('list-shell')).toBeVisible()
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect(page.getByTestId('list-profile')).toBeVisible()
  await expect(room.getByTestId('room-shell')).toBeAttached()
  await expect(room.getByTestId('room-view')).toBeAttached()
  await expect(room.getByTestId('bots-input')).toBeAttached()
  for (const shown of windows()) for (const id of GONE) await expect(shown.getByTestId(id)).toHaveCount(0)
})

test('no engine puts no banner over the list or the room and Settings opens from the list', async () => {
  for (const shown of windows()) await expect(shown.getByTestId('connect-banner')).toHaveCount(0)
  await openSettings(app)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-view')).toHaveCount(0)
})

test('the list head holds only search, plus, the profile, the tabs and settings', async () => {
  await expect(page.getByTestId('engram-menu-button')).toHaveCount(0)
  const head = page.locator('.list-head')
  expect(await head.getByRole('button').evaluateAll(rows => rows.map(row => row.getAttribute('data-testid')))).toEqual(['list-search-open', 'list-plus', 'list-tab-people', 'list-tab-chats'])
  await expect(page.locator('.list-foot').getByRole('button')).toHaveCount(1)
  await expect(page.getByTestId('list-settings')).toBeVisible()
  await expect(page.getByTestId('list-window')).not.toContainText(/workspace/i)
  await expect(page.locator('summary')).toHaveCount(0)
})

test('help lives in Settings without duplicate quick actions', async () => {
  for (const shown of windows()) await expect(shown.getByTestId('help-button')).toHaveCount(0)
  await openSettings(app)
  await expect(page.getByTestId('help-panel')).toHaveCount(0)
  const panel = page.getByTestId('settings-about')
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Openus', exact: true })).toBeVisible()
  await expect(panel).not.toContainText('Keyboard shortcuts')
  await expect(panel.getByTestId('settings-version')).toBeVisible()
  await expect(page.getByTestId('settings-export-logs')).toHaveCount(0)
  await expect(panel.getByRole('button', { name: 'Remember' })).toHaveCount(0)
  await closeSettings()
})

test('there is no notes screen; the list has no message box and typing happens in a bot room', async () => {
  for (const shown of windows()) for (const id of ['sky-view', 'note-sheet', 'list-view']) await expect(shown.getByTestId(id)).toHaveCount(0)
  await expect(page.locator('textarea')).toHaveCount(0)
  await expect(room.locator('textarea')).not.toHaveCount(0)
  expect((await page.evaluate(() => window.engram.listNotes())).map(one => one.id)).toContain('n-hello-0001')
})

test('the list shows chats only, shows a rename made through the app, has no routines library, and a right-click opens the profile', async () => {
  await expect(page.getByTestId('list-window')).toBeVisible({ timeout: 60_000 })
  for (const id of ['engine-status', 'sweep-status', 'filing-retry', 'sidebar-chats', 'sidebar-routines']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.locator('.list-head input, .list-head textarea')).toHaveCount(0)
  const bot = await page.evaluate(() => window.engram.botCreate({ name: 'Scout', purpose: 'finds things out' }))
  const row = page.getByTestId(`list-row-${bot.id}`)
  await expect(page.getByTestId('list-section-mine').getByTestId(`list-row-${bot.id}`)).toContainText('Scout')
  await page.evaluate(id => window.engram.botUpdate(id, { name: 'Scout two' }), bot.id)
  await expect(row).toContainText('Scout two')

  await row.locator('button').click({ button: 'right' })
  await expect(menus(page)).toHaveCount(0)
  await expect(page.getByTestId('profile-sheet')).toContainText('Scout two')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('profile-sheet')).toHaveCount(0)

  await addRoutine(paths, { name: 'Portal notices', steps: [{ kind: 'open', url: 'https://example.com/notices' }] })
  const expectNoLibrary = async () => {
    for (const shown of windows()) await expect(shown.locator('[data-testid^="sidebar-routine"], [data-testid="routines-view"], [data-testid="activity-routines"]')).toHaveCount(0)
    await expect(page.getByTestId('list-section-mine')).toBeVisible()
  }
  await expectNoLibrary()
  const chatsBefore = await page.evaluate(() => window.engram.botsList().then(bots => bots.length))
  await page.evaluate(() => { window.dispatchEvent(new Event('engram:open-routines')) })
  await expectNoLibrary()
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(chatsBefore)
  expect(await page.evaluate(() => window.engram.chatActive())).toEqual([])

  for (const shown of windows()) {
    await expect(shown.getByTestId('bot-welcome')).toHaveCount(0)
    await expect(shown.getByTestId('bots-suggestion')).toHaveCount(0)
  }
  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect(page.getByTestId(`list-row-${bot.id}`)).toContainText('Scout two')
  await expect(page.getByTestId('bots-suggestion')).toHaveCount(0)
})

test('help is reachable through Settings while a room is open', async () => {
  await expect(room.getByTestId('room-view')).toBeAttached()
  await openSettings(app)
  await expect(page.getByTestId('settings-about')).toBeVisible()
  await expect(room.getByTestId('settings-view')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-about')).toHaveCount(0)
})

test('the command shortcut opens no palette; Help is reached through Settings', async () => {
  for (const shown of windows()) {
    await shown.keyboard.press('ControlOrMeta+Shift+p')
    await expect(palette(shown)).toHaveCount(0)
    await expect(shown.getByRole('option', { name: 'Read the weekly digest' })).toHaveCount(0)
  }
  await openSettings(app)
  await expect(page.getByTestId('settings-about')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('help-panel')).toHaveCount(0)
})

test('the list has no folders, no drag, no keyboard rename and no row menu', async () => {
  const ids = await page.evaluate(async () => {
    const result: string[] = []
    for (const name of ['Alpha', 'Beta']) result.push((await window.engram.botCreate({ name: `chat ${name}` })).id)
    return result
  })
  const item = (id: string) => page.getByTestId(`list-row-${id}`)
  for (const id of ids) {
    await expect(page.getByTestId('list-section-mine').getByTestId(`list-row-${id}`)).toBeVisible()
    await expect(item(id)).not.toHaveAttribute('draggable')
    await expect(item(id).locator('button')).not.toHaveAttribute('draggable')
  }
  await expect(page.locator('[data-testid^="sidebar-folder-"], .sidebar-folder-head, [data-testid="sidebar-new-folder"]')).toHaveCount(0)
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  try {
    const source = item(ids[1]!).locator('button'), destination = item(ids[0]!).locator('button')
    await source.dispatchEvent('dragstart', { dataTransfer })
    expect(await dataTransfer.evaluate(data => data.getData('application/x-engram-sidebar'))).toBe('')
    await destination.dispatchEvent('dragover', { dataTransfer })
    await destination.dispatchEvent('drop', { dataTransfer })
    await source.dispatchEvent('dragend', { dataTransfer })
  } finally { await dataTransfer.dispose() }
  await expect(page.locator('.list-row[data-insert], .sidebar-drop-target')).toHaveCount(0)
  await item(ids[0]!).locator('button').focus()
  await page.keyboard.press('F2')
  await expect(page.locator('.list-body input')).toHaveCount(0)
  await expect(item(ids[0]!)).toContainText('chat Alpha')
  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible()
  for (const id of ids) await expect(item(id)).toBeVisible()
  expect((await page.evaluate(() => window.engram.botsList())).filter(bot => ids.includes(bot.id)).map(bot => bot.name)).toEqual(['chat Alpha', 'chat Beta'])
})

test('Ctrl+L opens nothing in the list or the room', async () => {
  const count = app.windows().length
  for (const shown of windows()) {
    await shown.keyboard.press('ControlOrMeta+l')
    await expect(palette(shown)).toHaveCount(0)
  }
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect(room.getByTestId('room-view')).toBeAttached()
  expect(app.windows()).toHaveLength(count)
})

test('no star map or note sheet is reachable; the note is still readable through the app', async () => {
  for (const shown of windows()) {
    await expect(shown.locator('[data-node-id]')).toHaveCount(0)
    for (const id of ['brain-graph', 'note-sheet', 'note-editor', 'meta-bar', 'cm-host']) await expect(shown.getByTestId(id)).toHaveCount(0)
  }
  expect(await page.evaluate(() => window.engram.readNoteBody('n-hello-0001'))).toContain('The very first note')
})

test('derived notes keep their links with no sky to show them', async () => {
  const notes = await page.evaluate(() => window.engram.readNote('n-argo-0002'))
  expect(notes.note.derived_from).toEqual(['n-argo-0001'])
  for (const shown of windows()) await expect(shown.getByTestId('sky-view')).toHaveCount(0)
})

test('Ctrl+P opens no quick-open palette and no note sheet', async () => {
  for (const shown of windows()) {
    await shown.keyboard.press('ControlOrMeta+p')
    await expect(palette(shown)).toHaveCount(0)
    await expect(shown.getByTestId('note-sheet')).toHaveCount(0)
  }
})

test('file and text drops do not capture memories or navigate the app', async () => {
  const before = (await readdir(paths.inbox)).filter((f) => f.endsWith('.md')).length
  for (const [shown, shell] of [[page, 'list-shell'], [room, 'room-shell']] as const) {
    await expect(shown.getByTestId(shell)).toBeAttached()
    const url = shown.url()
    const prevented = await shown.evaluate((shell) => {
      const target = document.querySelector(`[data-testid="${shell}"]`)!
      return ['text', 'file'].map((kind) => {
        const data = new DataTransfer()
        if (kind === 'text') data.setData('text/plain', 'dropped e2e memo')
        else data.items.add(new File(['fixture'], 'attachment.txt', { type: 'text/plain' }))
        const event = new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })
        target.dispatchEvent(event)
        return event.defaultPrevented
      })
    }, shell)
    expect(prevented).toEqual([true, true])
    await expect(shown.locator('.drop-overlay')).toHaveCount(0)
    await shown.keyboard.press('ControlOrMeta+Shift+p')
    await expect(palette(shown)).toHaveCount(0)
    await expect(shown.getByRole('option', { name: /Import/i })).toHaveCount(0)
    expect(shown.url()).toBe(url)
  }
  expect((await readdir(paths.inbox)).filter((f) => f.endsWith('.md')).length).toBe(before)
})

test('the notes list screen is gone; notes stay listed through the app with their dates', async () => {
  for (const shown of windows()) {
    await expect(shown.getByTestId('list-view')).toHaveCount(0)
    await expect(shown.getByTestId('list-filter')).toHaveCount(0)
    await expect(shown.locator('[data-testid="list-row"]')).toHaveCount(0)
  }
  const notes = await page.evaluate(() => window.engram.listNotes())
  expect(notes.map(one => one.id)).toEqual(expect.arrayContaining(['n-hello-0001', 'n-kick-0001', 'n-ship-0001']))
  expect(await page.evaluate(() => window.engram.readNoteBody('n-kick-0001'))).toContain('Project kickoff meeting.')
})

test('approving the seeded supersede card flips frontmatter, with no palette or review sheet to go through', async () => {
  for (const shown of windows()) {
    await shown.keyboard.press('ControlOrMeta+Shift+p')
    await expect(palette(shown)).toHaveCount(0)
    await expect(shown.getByTestId('review-sheet')).toHaveCount(0)
  }
  const card = (await page.evaluate(() => window.engram.listCards())).find(one => one.cardType === 'supersede' && one.targets.includes('n-rule-0001'))!
  expect(card.status).toBe('proposed')
  await page.evaluate(id => window.engram.approveCard(id, {}), card.id)
  await expect
    .poll(async () => (await frontOf('n-rule-0001'))?.['status'] ?? 'pending', { timeout: 20_000 })
    .toBe('superseded')
  const noteFiles = await readdir(paths.notes)
  let replacementFound = false
  for (const file of noteFiles) {
    const note = parseNote(await readFile(join(paths.notes, file), 'utf8'))
    if (note.front.supersedes.includes('n-rule-0001')) {
      replacementFound = true
      expect(note.body).toContain('Fridays')
    }
  }
  expect(replacementFound).toBe(true)
})
