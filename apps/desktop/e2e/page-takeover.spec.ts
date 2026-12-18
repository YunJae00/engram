import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { NO_ERROR, peerWorld, visibleRows } from './peer-world.js'
import { expandPreview, sendEngramEvent, windowPng, windowSize } from './navigation.js'
import { roomWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

test('a page the person takes over stays theirs past any still pause, and the bot types only after 다 했어요', async () => {
  const typed: string[] = []
  const server = createServer((request, response) => {
    const asked = new URL(request.url ?? '/', 'http://fixture')
    if (asked.pathname === '/typed') { typed.push(asked.searchParams.get('v') ?? ''); response.end(); return }
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end('<html><title>Booking form</title><h1>Booking form</h1><label>Name <input name="name" oninput="fetch(\'/typed?v=\'+encodeURIComponent(this.value))"></label></html>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No fixture port')
  const url = `http://127.0.0.1:${address.port}/`
  try {
    const world = await peerWorld('e2e-page-takeover', ['하늘'], {
      하늘: [[{ say: '예약 폼 열게요.' }, { tool: 'open_page', args: { url } }, { wait: 10_000 }, { tool: 'page_steps', args: { steps: [{ do: 'type', target: 'Name', text: 'Haneul', reader: 'app' }] } }, { say: '이름 넣었어요.' }]],
    })
    const haneul = world.bots['하늘']!
    app = await world.launch(undefined, { ENGRAM_BROWSER_EXTERNAL: '1' })
    const pane = await roomWindow(app, haneul.id, 60_000)
    await windowSize(app, pane, 1400, 900)
    await pane.getByTestId('bots-input').fill('예약 폼에 내 이름 넣어줘')
    await pane.getByTestId('bots-input').press('Enter')
    const lane = `bot-${haneul.id}`
    await expect(pane.getByTestId('activity-label')).not.toHaveText('', { timeout: 30_000 })
    const size = { width: 1280, height: 720 }
    const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x60), size).toPNG().toString('base64'), size)
    for (const event of [{ type: 'agent:live', on: true, url, lane }, { type: 'agent:frame', lane, url, data, ...size }]) await sendEngramEvent(app, event)
    await expandPreview(pane)
    await pane.getByTestId('work-panel-bigger').click()
    const web = pane.getByTestId('web-pane')
    await expect(web.getByTestId('live-address')).toHaveValue(url, { timeout: 30_000 })
    await web.getByTestId('web-take-over').click()
    const status = web.getByTestId('web-work-status')
    await expect(status).toHaveAttribute('data-held', 'true')
    await expect(status.getByTestId('web-hand-back')).toHaveText('다 했어요')
    await expect(status).toContainText('지금은 직접 쓰고 계세요')
    const face = pane.getByTestId('room-head').locator('.avatar').first()
    await expect(face).toHaveAttribute('data-state', 'waiting')
    await pane.waitForTimeout(12_000)
    expect(typed).toEqual([])
    await expect(status).toHaveAttribute('data-held', 'true')
    await mkdir(SHOTS, { recursive: true })
    await writeFile(`${SHOTS}W2-1-takeover-strip.png`, await windowPng(app, pane))

    await status.getByTestId('web-hand-back').click()
    await expect(status).not.toHaveAttribute('data-held', 'true')
    await expect(status.getByTestId('web-hand-back')).toHaveCount(0)
    await expect.poll(() => typed.at(-1), { timeout: 30_000 }).toBe('Haneul')
    await writeFile(`${SHOTS}W2-2-handed-back.png`, await windowPng(app, pane))
    await expect.poll(() => visibleRows(pane.getByTestId('bots-thread')), { timeout: 30_000 }).toEqual(['나:예약 폼에 내 이름 넣어줘', '봇:예약 폼 열게요.', '봇:이름 넣었어요.'])
    await expect(face).not.toHaveAttribute('data-state', 'waiting')
    await expect(pane.locator(NO_ERROR)).toHaveCount(0)
  } finally {
    server.close()
  }
})
