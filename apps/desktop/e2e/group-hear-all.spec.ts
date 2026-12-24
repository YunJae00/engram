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

const LONG = Array.from({ length: 30 }, (_, at) => `${at + 1}. 후보지 ${at + 1}번은 역에서 ${at + 3}분 거리예요.`).join('\n')

test('a message that names nobody is answered by one member: its typing row names it before any bubble and is gone after, a long reply is folded and opens, a member that passes stays silent, and when all pass the first one answers', async () => {
  const world = await peerWorld('e2e-group-hear', ['한결', '소이', '태오', '라온'], {
    소이: [[{ wait: 4_000 }, { say: LONG }], [{ tool: 'pass' }], [{ tool: 'pass' }]],
    태오: [[{ wait: 2_000 }, { say: '다음 주 금요일이 비어 있어요.' }], [{ tool: 'pass' }], [{ say: '예약은 제가 해 둘게요.' }]],
    라온: [[{ tool: 'pass' }]],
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
  const speakers = pane.getByTestId('bubble-speaker'), typing = pane.getByTestId('bots-typing'), replies = pane.locator('.bubble-msg.assistant')
  const stored = async () => (await readBotTranscript(world.paths, group)).filter(turn => turn.role === 'assistant').map(turn => [turn.by?.name, turn.text])
  await pane.getByTestId('bots-input').fill('다음 주 워크숍 장소 어디가 좋을까')
  await pane.getByTestId('bots-input').press('Enter')
  await expect(typing.getByTestId('activity-label')).toHaveText('소이가 입력하고 있어요', { timeout: 30_000 })
  await expect(typing).toHaveCount(1)
  await expect(replies).toHaveCount(0)
  await expect(speakers).toHaveText(['소이'])
  await mkdir(SHOTS, { recursive: true })
  await writeFile(`${SHOTS}B3-1-typing-row.png`, await windowPng(app, list))

  await expect(replies).toHaveCount(1, { timeout: 30_000 })
  await expect(typing).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(stored, { timeout: 20_000 }).toEqual([['소이', LONG]])
  const fold = pane.getByTestId('bubble-fold'), unfold = pane.getByTestId('bubble-unfold')
  await expect(fold).toHaveAttribute('data-fold', 'folded')
  await expect(unfold).toHaveText('전체 보기')
  const sizes = () => fold.evaluate(box => ({ shown: box.clientHeight, all: box.scrollHeight, line: parseFloat(getComputedStyle(box).lineHeight) }))
  const folded = await sizes()
  expect(folded.all).toBeGreaterThan(folded.shown)
  expect(Math.round(folded.shown / folded.line)).toBe(12)
  await writeFile(`${SHOTS}B3-2-folded.png`, await windowPng(app, list))
  await unfold.click()
  await expect(fold).toHaveAttribute('data-fold', 'open')
  await expect(unfold).toHaveCount(0)
  const opened = await sizes()
  expect(opened.shown).toBe(opened.all)
  await expect(fold).toContainText('후보지 30번은 역에서 32분 거리예요.')
  await expect(speakers).toHaveText(['소이'])
  await expect(pane.locator(NO_ERROR)).toHaveCount(0)

  await pane.getByTestId('bots-input').fill('그럼 날짜는 언제로 할까')
  await pane.getByTestId('bots-input').press('Enter')
  await expect(typing.getByTestId('activity-label')).toHaveText('태오가 입력하고 있어요', { timeout: 30_000 })
  await expect(typing).toHaveCount(1)
  await expect(speakers).toHaveText(['소이', '태오'], { timeout: 30_000 })
  await expect.poll(stored, { timeout: 30_000 }).toEqual([['소이', LONG], ['태오', '다음 주 금요일이 비어 있어요.']])
  await expect(typing).toHaveCount(0, { timeout: 30_000 })
  await expect(pane.getByTestId('bubble-unfold')).toHaveCount(0)

  await pane.getByTestId('bots-input').fill('예약은 누가 하지')
  await pane.getByTestId('bots-input').press('Enter')
  await expect.poll(stored, { timeout: 30_000 }).toEqual([['소이', LONG], ['태오', '다음 주 금요일이 비어 있어요.'], ['태오', '예약은 제가 해 둘게요.']])
  await expect(typing).toHaveCount(0, { timeout: 30_000 })
  expect((await visibleRows(pane.getByTestId('bots-thread'))).slice(-4)).toEqual(['나:그럼 날짜는 언제로 할까', '봇:다음 주 금요일이 비어 있어요.', '나:예약은 누가 하지', '봇:예약은 제가 해 둘게요.'])
  for (const bot of [soi!, teo!, raon!]) expect(await readBotTranscript(world.paths, bot.id)).toEqual([])
  await expect(pane.locator(NO_ERROR)).toHaveCount(0)
  await writeFile(`${SHOTS}B3-3-all-pass.png`, await windowPng(app, list))
})
