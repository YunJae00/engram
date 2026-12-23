import { expect, test, type ElectronApplication } from '@playwright/test'
import { changeRooms, newRoom, readBotTranscript } from 'core'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { NO_ERROR, peerWorld, visibleRows } from './peer-world.js'
import { windowPng, windowSize } from './navigation.js'
import { listWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

test('a message that names nobody reaches every member at once: one reply streams while the others think, the one that passes stays silent, and when all pass the last to speak answers', async () => {
  const world = await peerWorld('e2e-group-hear', ['한결', '소이', '태오', '라온'], {
    소이: [[{ say: '저는 성수 쪽이 좋아요.' }, { wait: 8_000 }, { say: ' 역에서 가깝고 넓어요.' }], [{ tool: 'pass' }]],
    태오: [[{ wait: 2_000 }, { say: '강남도 괜찮아요.' }], [{ tool: 'pass' }], [{ say: '다음 주 금요일이 비어 있어요.' }]],
    라온: [[{ wait: 1_500 }, { tool: 'pass' }], [{ tool: 'pass' }]],
  })
  const [soi, teo, raon] = ['소이', '태오', '라온'].map(name => { const bot = world.bots[name]; if (!bot) throw new Error(name); return bot })
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom([soi!.id, teo!.id, raon!.id], bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value.id
  app = await world.launch()
  const list = await listWindow(app)
  await windowSize(app, list, 1600, 900)
  const pane = list.locator('[data-testid=main-room]')
  await list.getByTestId(`list-row-${group}`).click()
  await pane.locator(`[data-room="${group}"]`).waitFor({ state: 'attached' })
  await pane.getByTestId('bots-input').fill('다음 주 워크숍 장소 어디가 좋을까')
  await pane.getByTestId('bots-input').press('Enter')
  const speakers = pane.getByTestId('bubble-speaker'), strip = pane.getByTestId('member-strip')
  await expect(speakers).toHaveText(['소이'], { timeout: 30_000 })
  await expect.poll(async () => await visibleRows(pane.getByTestId('bots-thread')), { timeout: 30_000 }).toEqual(['나:다음 주 워크숍 장소 어디가 좋을까', '봇:저는 성수 쪽이 좋아요.'])
  await expect(strip.getByTestId(`member-${teo!.id}`).locator('.avatar')).toHaveAttribute('data-state', 'thinking')
  await expect(strip.getByTestId(`member-${soi!.id}`).locator('.avatar')).toHaveAttribute('data-state', 'thinking')
  await mkdir(SHOTS, { recursive: true })
  await writeFile(`${SHOTS}B3-1-two-thinking.png`, await windowPng(app, list))

  await expect(speakers).toHaveText(['소이', '태오'], { timeout: 30_000 })
  await expect.poll(async () => await visibleRows(pane.getByTestId('bots-thread')), { timeout: 30_000 }).toEqual(['나:다음 주 워크숍 장소 어디가 좋을까', '봇:저는 성수 쪽이 좋아요. 역에서 가깝고 넓어요.', '봇:강남도 괜찮아요.'])
  await expect(pane.getByTestId('bots-typing')).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(async () => (await readBotTranscript(world.paths, group)).filter(turn => turn.role === 'assistant').map(turn => [turn.by?.name, turn.text]), { timeout: 20_000 }).toEqual([['소이', '저는 성수 쪽이 좋아요. 역에서 가깝고 넓어요.'], ['태오', '강남도 괜찮아요.']])
  await expect(pane.locator(NO_ERROR)).toHaveCount(0)
  await writeFile(`${SHOTS}B3-2-settled.png`, await windowPng(app, list))

  await pane.getByTestId('bots-input').fill('그럼 날짜는 언제로 할까')
  await pane.getByTestId('bots-input').press('Enter')
  await expect(speakers).toHaveText(['소이', '태오', '태오'], { timeout: 30_000 })
  await expect.poll(async () => await visibleRows(pane.getByTestId('bots-thread')), { timeout: 30_000 }).toEqual(['나:다음 주 워크숍 장소 어디가 좋을까', '봇:저는 성수 쪽이 좋아요. 역에서 가깝고 넓어요.', '봇:강남도 괜찮아요.', '나:그럼 날짜는 언제로 할까', '봇:다음 주 금요일이 비어 있어요.'])
  await expect(pane.getByTestId('bots-typing')).toHaveCount(0, { timeout: 30_000 })
  for (const bot of [soi!, teo!, raon!]) expect(await readBotTranscript(world.paths, bot.id)).toEqual([])
  await expect(pane.locator(NO_ERROR)).toHaveCount(0)
  await writeFile(`${SHOTS}B3-3-all-pass.png`, await windowPng(app, list))
})
