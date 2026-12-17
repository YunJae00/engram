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

test('a member working in a group shows its live turn and its page in the group room, and its own room shows nothing of it', async () => {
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
  await expect(speakers).toHaveText(['태오'], { timeout: 30_000 })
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
  await expect(speakers).toHaveText(['태오'])
  await expect(typing).toBeVisible()
  expect(await visibleRows(pane.getByTestId('bots-thread'))).toEqual(['나:@태오 역 앞에 주차할 데 있나 봐줘', '봇:역 앞 지도 볼게요.'])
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
