import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { peerWorld, visibleRows } from './peer-world.js'
import { windowPng, windowSize } from './navigation.js'
import { listWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
const SIGN_IN = 'AI가 아직 연결되지 않았어요. 설정에서 AI에 로그인하면 바로 이어서 할게요.'
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

test('while no AI is signed in, three messages get one sign-in line; once signed in, the answer is the row\'s last line', async () => {
  const world = await peerWorld('e2e-signed-out-line', ['라온'], { 라온: [[{ say: '빨래는 오후 세 시에 걷으면 돼요.' }]] })
  const raon = world.bots['라온']!
  app = await world.launch(undefined, { ENGRAM_ENGINE: 'none' })
  let list = await listWindow(app)
  await windowSize(app, list, 1200, 800)
  let pane = list.locator('[data-testid=main-room]')
  await list.getByTestId(`list-row-${raon.id}`).click()
  await pane.locator(`[data-room="${raon.id}"]`).waitFor({ state: 'attached' })
  const said: string[] = []
  for (const text of ['빨래 언제 걷을까', '비 온대', '아직 연결 안 됐어?']) {
    await pane.getByTestId('bots-input').fill(text)
    await pane.getByTestId('bots-input').press('Enter')
    said.push(`나:${text}`)
    await expect.poll(async () => (await visibleRows(pane.getByTestId('bots-thread'))).filter(row => row.startsWith('나:')), { timeout: 30_000 }).toEqual(said)
    await expect(pane.getByTestId('bots-typing')).toHaveCount(0, { timeout: 30_000 })
  }
  await expect.poll(async () => await visibleRows(pane.getByTestId('bots-thread')), { timeout: 30_000 }).toEqual(['나:빨래 언제 걷을까', `봇:${SIGN_IN}`, '나:비 온대', '나:아직 연결 안 됐어?'])
  await expect(pane.locator('[data-testid=bubble-failed], [data-testid=chat-notice]')).toHaveCount(0)
  await app.close()

  app = await world.launch()
  list = await listWindow(app)
  await windowSize(app, list, 1200, 800)
  pane = list.locator('[data-testid=main-room]')
  await list.getByTestId(`list-row-${raon.id}`).click()
  await pane.locator(`[data-room="${raon.id}"]`).waitFor({ state: 'attached' })
  await pane.getByTestId('bots-input').fill('이제 됐지? 빨래 언제 걷어')
  await pane.getByTestId('bots-input').press('Enter')
  await expect.poll(async () => await visibleRows(pane.getByTestId('bots-thread')), { timeout: 30_000 }).toEqual(['나:빨래 언제 걷을까', `봇:${SIGN_IN}`, '나:비 온대', '나:아직 연결 안 됐어?', '나:이제 됐지? 빨래 언제 걷어', '봇:빨래는 오후 세 시에 걷으면 돼요.'])
  await expect(pane.getByTestId('bots-typing')).toHaveCount(0, { timeout: 30_000 })
  await expect(list.getByTestId(`list-row-${raon.id}`).locator('.list-row-line')).toHaveText('빨래는 오후 세 시에 걷으면 돼요.')
  await pane.getByTestId('bots-thread').evaluate(node => Promise.all(node.getAnimations({ subtree: true }).filter(one => one.effect?.getComputedTiming().endTime !== Infinity).map(one => one.finished)))
  await mkdir(SHOTS, { recursive: true })
  await writeFile(`${SHOTS}B10-2-row-after-recovery.png`, await windowPng(app, list))
})
