import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { createBot, initVault, type VaultPaths } from 'core'
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chooseFile, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

test.describe.configure({ mode: 'serial' })
const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let page: Page
let paths: VaultPaths
let input: string
let firstId: string

test.beforeAll(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  const root = await mkdtemp(join(REPO_TMP, 'e2e-attachments-'))
  paths = await initVault(root, { git: false })
  input = join(root, 'request.txt')
  await writeFile(input, 'The delivery date is September 22. Please use this attached reference.')
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: await mkdtemp(join(REPO_TMP, 'e2e-attachments-userdata-')),
    ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1',
    ENGRAM_MOCK_DIR: fileURLToPath(new URL('../../../fixtures/mock-responses', import.meta.url)),
  } })
  await listWindow(app)
  firstId = (await createBot(paths, { name: 'Attachment chat' })).id
  page = await roomWindow(app, firstId)
  await expect(page.getByTestId('bot-empty')).toBeVisible()
})
test.afterAll(async () => { await app?.close() })

test('one-line composer keeps one keyboard-accessible add button whose menu offers files and photos in both themes', async () => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, theme] of [[1280, 'light'], [620, 'dark']] as const) {
    await page.setViewportSize({ width, height: 840 })
    await page.evaluate(async theme => window.engram.settingsSet({ ...await window.engram.settingsGet(), theme }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const add = page.getByTestId('bots-input-add'), menu = page.getByTestId('composer-menu')
    await expect(page.locator('.chat-add-button')).toHaveCount(1)
    await expect(menu).toHaveCount(0)
    await expect(add).toHaveAttribute('aria-label', 'Add to conversation')
    await add.focus(); await page.keyboard.press('Enter')
    await expect(menu.getByRole('menuitem')).toHaveText(['Attach files', 'Attach photos'])
    await expect(page.getByTestId('composer-add-file')).toBeFocused()
    await writeFile(join(REPO_TMP, `composer-add-${theme}.png`), await windowPng(app, page))
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(page.getByTestId('bots-input')).toBeFocused()
    await add.focus(); await page.keyboard.press('Enter')
    await expect(page.getByTestId('composer-add-file')).toBeFocused()
    await (await chooseFile(page, () => page.keyboard.press('Enter'))).setFiles([])
    await expect(menu).toHaveCount(0)
    await add.click()
    await expect(menu).toBeVisible()
    await page.getByTestId('bots-input').click()
    await expect(menu).toBeHidden()
    const resting = await page.locator('.chat-write').evaluate(node => node.getBoundingClientRect().height)
    await page.getByTestId('bots-input').fill('One\nTwo\nThree')
    expect(await page.getByTestId('bots-input').evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThan(60)
    await page.getByTestId('bots-input').fill('')
    expect(await page.locator('.chat-write').evaluate(node => node.getBoundingClientRect().height)).toBe(resting)
    expect(resting).toBeLessThanOrEqual(88)
  }
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.evaluate(async () => window.engram.settingsSet({ ...await window.engram.settingsGet(), theme: 'light' }))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
})

test('native picker attaches a file to a new bot room without importing it into the notes', async () => {
  await page.getByTestId('bots-input-add').click()
  await (await chooseFile(page, () => page.getByTestId('composer-add-file').click())).setFiles(input)
  await expect(page.getByLabel('Attached files')).toContainText('request.txt')
  await expect(page.getByTestId('bots-input-send')).toBeEnabled()
  await page.getByTestId('bots-input-send').click()
  await expect(page.getByTestId('bot-empty')).toHaveCount(0)
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last().getByTestId('chat-file-card')).toContainText('request.txt')
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last().locator('.chat-user-text')).toHaveCount(0)
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.assistant').last()).toContainText('Record this if you want it kept')
  await expect(page.locator('[data-testid="room-view"] .bubble-stop')).toHaveCount(0)
  const turns = await page.evaluate(id => window.engram.botTranscript(id), firstId)
  expect(turns.filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['Attached: request.txt'])
  expect(await readdir(paths.inbox)).toEqual([])
  expect(await readdir(paths.sources)).toEqual([])
  await expect.poll(async () => (await readdir(paths.notes)).filter((name) => name !== 'n-person-profile.md')).toEqual([])
  expect(await readdir(join(paths.cache, 'chat-attachments'))).toHaveLength(1)
})

test('keeps pending attachments in their own room window, removes them, and accepts drop and paste', async () => {
  const second = await createBot(paths, { name: 'Separate attachment chat' })
  await page.getByTestId('bots-input-files').setInputFiles(input)
  await expect(page.getByLabel('Attached files')).toContainText('request.txt')
  const other = await roomWindow(app, second.id)
  await expect(other.getByLabel('Attached files')).toHaveCount(0)
  expect(await roomWindow(app, firstId)).toBe(page)
  await expect(page.getByLabel('Attached files')).toContainText('request.txt')
  await page.getByRole('button', { name: 'Remove request.txt', exact: true }).click()
  await expect(page.getByLabel('Attached files')).toHaveCount(0)
  await page.getByTestId('bots-input').evaluate(node => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['Dropped file evidence'], 'dropped.txt', { type: 'text/plain' }))
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(page.getByLabel('Attached files')).toContainText('dropped.txt')
  await page.getByTestId('bots-input').evaluate(node => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['Pasted file evidence'], 'pasted.txt', { type: 'text/plain' }))
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }))
  })
  await expect(page.getByLabel('Attached files')).toContainText('pasted.txt')
  await page.getByTestId('bots-input').fill('Compare the attached files.')
  await page.getByTestId('bots-input').press('Enter')
  await expect(page.getByTestId('bots-input')).toHaveValue('')
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last().locator('.chat-user-text')).toHaveText('Compare the attached files.')
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last().getByTestId('chat-file-card')).toHaveCount(2)
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.assistant').last()).toContainText('Record this if you want it kept')
  await expect(page.locator('[data-testid="room-view"] .bubble-stop')).toHaveCount(0)
  expect(await readdir(paths.inbox)).toEqual([])
  expect((await readdir(paths.notes)).filter((name) => name !== 'n-person-profile.md')).toEqual([])
})

test('rejects unsupported inputs visibly and accepts an image', async () => {
  await page.getByTestId('bots-input-files').setInputFiles({ name: 'unsupported.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('not allowed') })
  await expect(page.getByRole('alert')).toHaveText('unsupported.exe: Only text, PDF, Office documents, images and videos can be attached')
  await expect(page.getByLabel('Attached files')).toHaveCount(0)
  const pixel = await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.from([0, 0, 255, 255]), { width: 1, height: 1 }).toPNG().toString('base64'))
  await page.getByTestId('bots-input-files').setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: Buffer.from(pixel, 'base64') })
  await expect(page.getByLabel('Attached files')).toContainText('pixel.png')
  await expect(page.getByLabel('Attached files').getByRole('img', { name: 'pixel.png' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByTestId('bots-input-send')).toBeEnabled()
})

test('going to another room window and coming back preserves and sends the multiline draft and attachments', async () => {
  const id = firstId
  const draft = 'Review the attached image.\nKeep this second line separate.'
  await page.getByTestId('bots-input').fill(draft)
  await expect(page.getByTestId('mission-layout-2')).toHaveCount(0)
  const other = await page.evaluate(async id => (await window.engram.botsList()).find(bot => bot.id !== id)!.id, id)
  await expect((await roomWindow(app, other)).getByTestId('bots-input')).toHaveValue('')
  expect(await roomWindow(app, id)).toBe(page)
  await expect(page.getByTestId('bots-input')).toHaveValue(draft)
  await expect(page.getByLabel('Attached files')).toContainText('pixel.png')
  await page.getByTestId('bots-input-send').click()
  await expect(page.getByTestId('bots-input')).toHaveValue('')
  await expect(page.getByLabel('Attached files')).toHaveCount(0)
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last()).toContainText('Keep this second line separate.')
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.assistant').last()).toContainText('Record this if you want it kept')
  await expect.poll(async () => (await page.evaluate(id => window.engram.botTranscript(id), id)).filter(turn => turn.role === 'user').at(-1)?.text, { timeout: 30_000 }).toBe(`${draft}\n\nAttached: pixel.png`)
  const turns = await page.evaluate(id => window.engram.botTranscript(id), id)
  const sent = turns.filter(turn => turn.role === 'user').at(-1)!
  expect(sent.attachments).toHaveLength(1)
  await expect(page.getByTestId('bots-input')).toHaveValue('')
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last().locator('.chat-user-text')).toHaveText(draft)
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last().getByRole('img', { name: 'pixel.png' })).toBeVisible()
})

test('a dropped batch keeps its good files and names the one it refuses, long typing becomes a pasted-text card, and the keyboard stays in the composer after a click on send', async () => {
  const input = page.getByTestId('bots-input'), files = page.getByLabel('Attached files')
  await input.evaluate(node => {
    const transfer = new DataTransfer()
    for (const [name, text] of [['plan.md', 'Quarter plan'], ['photo.heic', 'raw camera bytes'], ['budget.csv', 'item,cost\npaper,3']] as const) transfer.items.add(new File([text], name))
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(page.getByRole('alert')).toHaveText('photo.heic: Only text, PDF, Office documents, images and videos can be attached')
  await expect(files.getByTestId('chat-file-card')).toHaveCount(2)
  await expect(files).toContainText('plan.md')
  await expect(files).toContainText('budget.csv')
  await expect(files).not.toContainText('photo.heic')
  for (const name of ['plan.md', 'budget.csv']) await page.getByRole('button', { name: `Remove ${name}`, exact: true }).click()
  await expect(files).toHaveCount(0)
  const long = Array.from({ length: 100 }, (_, i) => `line ${String(i).padStart(3, '0')} of the field notes.`).join(' ')
  expect(long.length).toBeGreaterThan(2500)
  await input.focus()
  await page.keyboard.insertText(long)
  await expect(input).toHaveValue('')
  await expect(files.getByTestId('chat-file-card')).toHaveCount(1)
  await expect(files.locator('pre')).toHaveText(long, { useInnerText: false })
  await page.getByRole('button', { name: 'Remove Pasted text.txt', exact: true }).click()
  await expect(files).toHaveCount(0)
  await input.fill('Count the notes.')
  await page.getByTestId('bots-input-send').click()
  await page.keyboard.type('and the photos')
  await expect(input).toHaveValue('and the photos')
  await expect(input).toBeFocused()
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').last()).toContainText('Count the notes.')
  await expect(page.locator('[data-testid="room-view"] .bubble-stop')).toHaveCount(0)
  await input.fill('')
})

test('typing past the limit while the attachments are full keeps the unsent draft as typed, and Send refuses it without clearing it', async () => {
  const input = page.getByTestId('bots-input'), files = page.getByLabel('Attached files')
  await input.evaluate(node => {
    const transfer = new DataTransfer()
    for (let i = 1; i <= 8; i++) transfer.items.add(new File([`note ${i}`], `note-${i}.md`))
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(files.getByTestId('chat-file-card')).toHaveCount(8)
  const draft = Array.from({ length: 50 }, (_, i) => `entry ${String(i).padStart(2, '0')} from the site visit.`).join(' ')
  await input.fill(draft)
  await input.focus()
  await page.keyboard.press('End')
  const typed = `${draft} and ${'more detail '.repeat(300)}`
  await page.keyboard.insertText(typed.slice(draft.length))
  await expect(page.getByRole('alert')).toHaveText('Pasted text.txt: Attach up to 8 files per message.')
  await expect(input).toHaveValue(typed)
  await expect(files.getByTestId('chat-file-card')).toHaveCount(8)
  await page.keyboard.type('!')
  await expect(input).toHaveValue(`${typed}!`)
  const asked = await page.locator('.bubble-msg.user').count()
  await input.press('Enter')
  await expect(page.getByRole('alert')).toHaveText('This message is over 2,000 characters. Please shorten it and send it again.')
  await expect(input).toHaveValue(`${typed}!`)
  await expect(page.locator('.bubble-msg.user')).toHaveCount(asked)
  await page.keyboard.type('?')
  await expect(input).toHaveValue(`${typed}!?`)
  for (let i = 1; i <= 8; i++) await page.getByRole('button', { name: `Remove note-${i}.md`, exact: true }).click()
  await expect(files).toHaveCount(0)
  await input.fill('')
})

test('in a small room window an image and a long draft stay inside a bounded composer, with attach and Send on screen', async () => {
  await page.setViewportSize({ width: 340, height: 420 })
  const pixel = await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.from([255, 0, 0, 255]), { width: 1, height: 1 }).toPNG().toString('base64'))
  await page.getByTestId('bots-input-files').setInputFiles({ name: 'tiny.png', mimeType: 'image/png', buffer: Buffer.from(pixel, 'base64') })
  await expect(page.getByLabel('Attached files').getByRole('img', { name: 'tiny.png' })).toBeVisible()
  const draft = Array.from({ length: 24 }, (_, i) => `Note ${i + 1} about the picture.`).join('\n')
  await page.getByTestId('bots-input').fill(draft)
  const input = page.getByTestId('bots-input')
  await expect.poll(() => input.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
  for (const id of ['bots-input-send', 'bots-input-add']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 })
  const composer = (await page.locator('.bots-write').boundingBox())!
  expect(composer.y + composer.height).toBeLessThanOrEqual(420)
  expect(composer.height).toBeLessThanOrEqual(420 * 0.7)
  expect((await page.getByTestId('bots-thread').boundingBox())!.height).toBeGreaterThan(40)
  await page.getByTestId('bots-input-send').click()
  await expect(input).toHaveValue('')
  await expect(page.getByLabel('Attached files')).toHaveCount(0)
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.assistant').last()).toContainText('Record this if you want it kept')
  await page.setViewportSize({ width: 1280, height: 840 })
})

test('long pasted text previews stay bounded while copy preserves the entire saved text', async () => {
  const text = 'Reference for the task\n' + 'Detailed source material.\n'.repeat(3000) + '마지막 줄 😀'
  await page.getByTestId('bots-input').evaluate((node, text) => {
    const transfer = new DataTransfer()
    transfer.setData('text/plain', text)
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }))
  }, text)
  await expect(page.getByTestId('bots-input')).toHaveValue('')
  const files = page.getByLabel('Attached files')
  await expect(files.locator('summary strong')).toHaveText('Reference for the task')
  await expect(files.locator('summary small')).toHaveText('Pasted text · Click to read')
  await files.locator('summary').click()
  await expect(files.locator('pre')).toHaveText(text.slice(0, 60_000))
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = text => { (globalThis as typeof globalThis & { copiedText?: string }).copiedText = text }
  })
  const copy = files.getByRole('button', { name: 'Copy Pasted text.txt', exact: true })
  await copy.focus()
  await page.keyboard.press('Enter')
  await expect(files.getByRole('status')).toHaveText('Copied')
  expect(await files.getByRole('status').evaluate(node => getComputedStyle(node).clipPath)).toBe('inset(50%)')
  expect(await app.evaluate(() => (globalThis as typeof globalThis & { copiedText?: string }).copiedText)).toBe(text)
  await expect(files.getByRole('status')).toHaveCount(0)
  const layout = await files.locator('.chat-file-card').evaluate(card => {
    const span = card.querySelector('summary > span')!
    const actions = card.querySelector('.chat-file-actions')!
    return { textRight: span.getBoundingClientRect().right - parseFloat(getComputedStyle(span).paddingRight), actionsLeft: actions.getBoundingClientRect().left }
  })
  expect(layout.textRight).toBeLessThanOrEqual(layout.actionsLeft)
  await app.evaluate(({ clipboard }) => { clipboard.writeText = () => { throw new Error('Clipboard unavailable') } })
  await copy.click()
  await expect(files.getByRole('alert')).toContainText('Could not copy the full attachment')
  await expect(files.getByRole('status')).toHaveCount(0)
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = text => { (globalThis as typeof globalThis & { copiedText?: string }).copiedText = text }
  })
  await copy.click()
  await expect(files.getByRole('status')).toHaveText('Copied')
  await expect(files.getByRole('alert')).toHaveCount(0)
  await windowPng(app, page, test.info().outputPath('pasted-text-card.png'))
})
