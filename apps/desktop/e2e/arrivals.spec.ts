import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { peerWorld, visibleRows } from './peer-world.js'
import { windowPng, windowSize } from './navigation.js'
import { listWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

test('a reply that lands in a room the person is not looking at counts unread and raises one notification with the bot\'s name; opening the room clears it', async () => {
  const world = await peerWorld('e2e-arrivals', ['가온', '보람'], {
    보람: [[{ wait: 4000 }, { say: '이번 주 토요일 오후에 비 소식이 있어요.' }]],
  })
  const [gaon, boram] = ['가온', '보람'].map(name => { const bot = world.bots[name]; if (!bot) throw new Error(name); return bot })
  app = await world.launch()
  const list = await listWindow(app)
  await windowSize(app, list, 1600, 900)
  await app.evaluate(({ Notification }) => {
    const box = globalThis as unknown as { notes: { title: string; body: string }[] }
    box.notes = []
    process.env['ENGRAM_HIDDEN'] = '0'
    Notification.prototype.show = function show(this: Electron.Notification) { box.notes.push({ title: this.title, body: this.body }) }
  })
  const notes = () => app!.evaluate(() => (globalThis as unknown as { notes: { title: string; body: string }[] }).notes)
  const pane = list.locator('[data-testid=main-room]')
  const open = async (id: string) => { await list.getByTestId(`list-row-${id}`).click(); await pane.locator(`[data-room="${id}"]`).waitFor({ state: 'attached' }) }
  const unread = list.getByTestId(`list-row-${boram!.id}`).getByTestId('list-unread')
  await open(boram!.id)
  await pane.getByTestId('bots-input').fill('토요일 날씨 어때?')
  await pane.getByTestId('bots-input').press('Enter')
  await open(gaon!.id)
  await expect(unread).toHaveText('1', { timeout: 30_000 })
  await expect(list.getByTestId(`list-row-${boram!.id}`).locator('.avatar').first()).toHaveAttribute('data-state', 'done')
  await expect.poll(notes, { timeout: 10_000 }).toEqual([{ title: '보람', body: '이번 주 토요일 오후에 비 소식이 있어요.' }])
  console.log('notifications', JSON.stringify(await notes()))
  await mkdir(SHOTS, { recursive: true })
  await writeFile(`${SHOTS}B5-1-unread-row.png`, await windowPng(app, list))
  await open(boram!.id)
  await expect.poll(async () => await visibleRows(pane.getByTestId('bots-thread')), { timeout: 30_000 }).toEqual(['나:토요일 날씨 어때?', '봇:이번 주 토요일 오후에 비 소식이 있어요.'])
  await expect(unread).toHaveCount(0)
  await open(gaon!.id)
  expect(await notes()).toHaveLength(1)
})
