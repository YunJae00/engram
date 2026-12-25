import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ root: '', shown: [] as { title: string; body: string }[], supported: true }))
vi.mock('electron', () => ({
  app: { getPath: () => fake.root },
  Notification: class { static isSupported() { return fake.supported } constructor(private words: { title: string; body: string }) {} show() { fake.shown.push(this.words) } },
}))

const words = async () => ({ title: 'Openus', body: '창을 닫아도 계속 켜져 있어요.' })
const relaunch = async () => { vi.resetModules(); return (await import('../src/main/tray-note.js')).trayNoteOnce }

beforeEach(async () => { fake.root = await mkdtemp(join(tmpdir(), 'tray-note-')); fake.shown = []; fake.supported = true })
afterEach(async () => { await rm(fake.root, { recursive: true, force: true }) })

it('closing the window says once that the app stays on, and never again after a relaunch', async () => {
  const first = await relaunch()
  await Promise.all([first(words), first(words)])
  await first(words)
  expect(fake.shown).toEqual([{ title: 'Openus', body: '창을 닫아도 계속 켜져 있어요.' }])
  expect(JSON.parse(await readFile(join(fake.root, 'settings.json'), 'utf8')).trayTold).toBe(true)
  const again = await relaunch()
  await again(words)
  expect(fake.shown).toHaveLength(1)
})

it('a computer that cannot show the note is not marked as told', async () => {
  fake.supported = false
  const note = await relaunch()
  await note(words)
  fake.supported = true
  await note(words)
  expect(fake.shown).toHaveLength(1)
})
