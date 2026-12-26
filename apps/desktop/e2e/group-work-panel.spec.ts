import { expect, test, type ElectronApplication } from '@playwright/test'
import { changeRooms, newRoom, readBotTranscript } from 'core'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { NO_ERROR, peerWorld, visibleRows } from './peer-world.js'
import { sendEngramEvent, windowPng, windowSize } from './navigation.js'
import { listWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

test('a member working in a group shows its name on the status line and its page in the group room, and its own room shows nothing of it', async () => {
  const world = await peerWorld('e2e-group-panel', ['한결', '소이', '태오', '라온'], {
    태오: [[{ say: '역 앞 지도 볼게요.' }, { tool: 'search_memory', args: { query: '역 앞 지도' } }, { wait: 120_000 }]],
  })
  const [soi, teo, raon] = ['소이', '태오', '라온'].map(name => { const bot = world.bots[name]; if (!bot) throw new Error(name); return bot })
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom([soi!.id, teo!.id, raon!.id], bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value.id
  app = await world.launch(undefined, { ENGRAM_BROWSER_EXTERNAL: '1' })
  const list = await listWindow(app)
  await windowSize(app, list, 1600, 900)
  const pane = list.locator('[data-testid=main-room]')
  await list.getByTestId(`list-row-${group}`).click()
  await pane.locator(`[data-room="${group}"]`).waitFor({ state: 'attached' })
  await pane.getByTestId('bots-input').fill('@태오 역 앞에 주차할 데 있나 봐줘')
  await pane.getByTestId('bots-input').press('Enter')
  const speakers = pane.getByTestId('bubble-speaker'), typing = pane.getByTestId('bots-typing')
  await expect(typing.getByTestId('activity-names')).toHaveText('태오', { timeout: 30_000 })
  await expect(typing.getByTestId('activity-label')).not.toHaveText('', { timeout: 30_000 })
  const lane = `bot-${group}@${teo!.id}`
  await list.evaluate(lane => (window as unknown as { engram: { agentLane(lane: string): Promise<unknown> } }).engram.agentLane(lane), lane)
  const size = { width: 1280, height: 720 }
  const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x60), size).toPNG().toString('base64'), size)
  for (const event of [{ type: 'agent:live', on: true, url: 'https://map.example.test/station', lane }, { type: 'agent:frame', lane, url: 'https://map.example.test/station', data, ...size }]) await sendEngramEvent(app, event)
  const panel = pane.getByTestId('web-pane')
  await expect(panel).toHaveAttribute('data-mode', 'side')
  await expect(panel.getByTestId('live-address')).toHaveValue('https://map.example.test/station')
  await expect(panel.locator('canvas[data-painted]')).toBeVisible({ timeout: 15_000 })
  await expect(speakers).toHaveCount(0)
  await expect(typing).toBeVisible()
  expect(await visibleRows(pane.getByTestId('bots-thread'))).toEqual(['나:@태오 역 앞에 주차할 데 있나 봐줘'])
  await mkdir(SHOTS, { recursive: true })
  await writeFile(`${SHOTS}B1-1-group-working.png`, await windowPng(app, list))

  await list.getByTestId(`list-row-${teo!.id}`).click()
  await pane.locator(`[data-room="${teo!.id}"]`).waitFor({ state: 'attached' })
  await expect(pane.getByTestId('room-head')).toContainText('태오')
  expect(await visibleRows(pane.getByTestId('bots-thread'))).toEqual([])
  await expect(pane.locator('.bubble-turn.live')).toHaveCount(0)
  await expect(pane.getByTestId('bots-typing')).toHaveCount(0)
  await expect(pane.getByTestId('web-pane')).toHaveCount(0)
  await expect(pane.getByTestId('work-panel')).toHaveCount(0)
  expect(await readBotTranscript(world.paths, teo!.id)).toEqual([])
  await expect(pane.locator(NO_ERROR)).toHaveCount(0)
  await writeFile(`${SHOTS}B1-2-own-room.png`, await windowPng(app, list))
})

test('two members on a screen in one group get one tab each with their own page, the mark sits by their faces, and a member\'s own room has no tab', async () => {
  const world = await peerWorld('e2e-group-seats', ['한결', '소이', '태오', '라온'], {})
  const [soi, teo, raon] = ['소이', '태오', '라온'].map(name => { const bot = world.bots[name]; if (!bot) throw new Error(name); return bot })
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom([soi!.id, teo!.id, raon!.id], bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value.id
  app = await world.launch(undefined, { ENGRAM_BROWSER_EXTERNAL: '1' })
  const list = await listWindow(app)
  await windowSize(app, list, 1600, 900)
  const pane = list.locator('[data-testid=main-room]')
  await list.getByTestId(`list-row-${group}`).click()
  await pane.locator(`[data-room="${group}"]`).waitFor({ state: 'attached' })
  const size = { width: 1280, height: 720 }
  const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x60), size).toPNG().toString('base64'), size)
  const pages = [[soi!, 'https://bakery.example.test/menu'], [teo!, 'https://bus.example.test/times']] as const
  const lanes = pages.map(([bot]) => `bot-${group}@${bot.id}`)
  await sendEngramEvent(app, { type: 'agent:lanes', lanes: [...lanes, 'default'] })
  for (const [bot, url] of pages) {
    const lane = `bot-${group}@${bot.id}`
    for (const event of [{ type: 'agent:live', on: true, url, lane }, { type: 'agent:frame', lane, url, data, page: bot.id, ...size }]) await sendEngramEvent(app, event)
  }
  const web = pane.getByTestId('web-pane'), seats = web.getByTestId('work-seats').getByRole('tab')
  await expect(seats).toHaveText(['소이', '태오'])
  expect(await seats.evaluateAll(tabs => tabs.map(tab => tab.getAttribute('aria-selected')))).toEqual(['false', 'true'])
  await expect(web.getByTestId('live-address')).toHaveValue('https://bus.example.test/times')
  await web.getByTestId(`work-seat-${soi!.id}`).click()
  await expect(pane.getByTestId('web-pane').getByTestId('live-address')).toHaveValue('https://bakery.example.test/menu')
  expect(await pane.getByTestId('web-pane').getByTestId('work-seats').getByRole('tab').evaluateAll(tabs => tabs.map(tab => `${tab.textContent}:${tab.getAttribute('aria-selected')}`))).toEqual(['소이:true', '태오:false'])
  await expect(pane.getByTestId('web-pane').locator('canvas[data-painted]')).toBeVisible({ timeout: 15_000 })
  const strip = pane.getByTestId('member-strip')
  expect(await strip.locator('[data-testid^="member-"]').evaluateAll(faces => faces.map(face => !!face.querySelector('[data-testid="screen-mark"]')))).toEqual([true, true, false])
  const marked = async () => (await Promise.all([soi!, teo!, raon!].map(bot => list.getByTestId(`list-row-${bot.id}`).getByTestId('screen-mark').count())))
  expect(await marked()).toEqual([1, 1, 0])
  await expect(pane.locator(NO_ERROR)).toHaveCount(0)
  await mkdir(SHOTS, { recursive: true })
  await writeFile(`${SHOTS}W1-1-group-two-tabs.png`, await windowPng(app, list))
  await writeFile(`${SHOTS}W1-3-mark-row-head.png`, await windowPng(app, list))

  await list.getByTestId(`list-row-${teo!.id}`).click()
  await pane.locator(`[data-room="${teo!.id}"]`).waitFor({ state: 'attached' })
  await expect(pane.getByTestId('room-head')).toContainText('태오')
  await expect(pane.getByTestId('web-pane')).toHaveCount(0)
  await expect(pane.getByTestId('work-panel')).toHaveCount(0)
  await expect(pane.getByTestId('work-seats')).toHaveCount(0)
  await expect(pane.getByTestId('room-head').getByTestId('screen-mark')).toHaveCount(0)
  expect(await marked()).toEqual([1, 1, 0])
  await writeFile(`${SHOTS}W1-2-own-room-empty.png`, await windowPng(app, list))

  await sendEngramEvent(app, { type: 'agent:lanes', lanes: [] })
  await expect(list.getByTestId('screen-mark')).toHaveCount(0)
})
