import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { NO_ERROR, peerWorld, visibleRows } from './peer-world.js'
import { sendEngramEvent, windowPng, windowSize } from './navigation.js'
import { roomWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

test('a sign-in only the person can do is one card that opens the page; after 다 했어요 the same step reads what is behind it', async () => {
  let signedIn = false
  const served: string[] = []
  const server = createServer((request, response) => {
    const asked = new URL(request.url ?? '/', 'http://fixture')
    if (asked.pathname === '/signed') { signedIn = true; response.end(); return }
    response.setHeader('content-type', 'text/html; charset=utf-8')
    served.push(signedIn ? 'statement' : 'sign-in')
    response.end(signedIn
      ? '<html><title>Statement</title><h1>March statement</h1><p>Balance: 412,000</p></html>'
      : '<html><title>Members sign in</title><h1>Members sign in</h1><label>Member number <input name="id"></label><label>Passcode <input type="password" name="pw"></label><button>Sign in</button></html>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No fixture port')
  const base = `http://127.0.0.1:${address.port}`
  const url = `${base}/statement`
  try {
    const world = await peerWorld('e2e-page-sign-in', ['보라'], {
      보라: [[{ say: '명세서 페이지 열게요.' }, { tool: 'open_page', args: { url } }, { say: '3월 잔액은 412,000원이에요.' }]],
    })
    const bora = world.bots['보라']!
    app = await world.launch(undefined, { ENGRAM_BROWSER_EXTERNAL: '1' })
    const pane = await roomWindow(app, bora.id, 60_000)
    await windowSize(app, pane, 1400, 900)
    await pane.getByTestId('bots-input').fill('3월 명세서 잔액 확인해줘')
    await pane.getByTestId('bots-input').press('Enter')
    const thread = pane.getByTestId('bots-thread')
    const open = thread.getByTestId('sign-in-open')
    await expect(open).toHaveText('화면 열기', { timeout: 45_000 })
    await expect(thread.getByTestId('task-approvals')).toContainText('로그인이나 확인이 필요해요')
    await expect(thread.getByTestId('task-approvals')).toContainText('127.0.0.1')
    const face = pane.getByTestId('room-head').locator('.avatar').first()
    await expect(face).toHaveAttribute('data-state', 'waiting')
    expect(served).toEqual(['sign-in'])
    await mkdir(SHOTS, { recursive: true })
    await writeFile(`${SHOTS}W3-1-signin-card.png`, await windowPng(app, pane))

    await open.click()
    const lane = `bot-${bora.id}`
    const size = { width: 1280, height: 720 }
    const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x60), size).toPNG().toString('base64'), size)
    for (const event of [{ type: 'agent:live', on: true, url, lane }, { type: 'agent:frame', lane, url, data, ...size }]) await sendEngramEvent(app, event)
    const web = pane.getByTestId('web-pane')
    const status = web.getByTestId('web-work-status')
    await expect(status).toHaveAttribute('data-held', 'true', { timeout: 30_000 })
    await expect(status.getByTestId('web-hand-back')).toHaveText('다 했어요')
    await expect(face).toHaveAttribute('data-state', 'waiting')
    await pane.waitForTimeout(3_000)
    expect(served).toEqual(['sign-in'])

    await fetch(`${base}/signed`)
    await status.getByTestId('web-hand-back').click()
    await expect.poll(() => served, { timeout: 30_000 }).toEqual(['sign-in', 'statement'])
    await expect.poll(() => visibleRows(thread), { timeout: 30_000 }).toEqual(['나:3월 명세서 잔액 확인해줘', '봇:명세서 페이지 열게요.', '결정:127.0.0.1 · 화면 열었어요', '봇:3월 잔액은 412,000원이에요.'])
    await writeFile(`${SHOTS}W3-3-settled.png`, await windowPng(app, pane))
    await expect(face).not.toHaveAttribute('data-state', 'waiting')
    await expect(pane.locator(NO_ERROR)).toHaveCount(0)
  } finally {
    server.close()
  }
})
