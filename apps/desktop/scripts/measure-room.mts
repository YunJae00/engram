import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type Page } from '@playwright/test'
import { listWindow, roomWindow } from '../e2e/room-window.mjs'
import { latencyFails, latencyTable } from './latency-table.mts'

interface Ask { id: string; text: string; cap: number; waitBefore?: number }
const [outArg, asksArg] = process.argv.slice(2)
const runtimes = process.env['ENGRAM_MEASURE_RUNTIMES']
if (!outArg || !asksArg || !runtimes || !existsSync(runtimes)) throw new Error('usage: ENGRAM_MEASURE_RUNTIMES=<a userData runtimes folder> measure-room.mts <outdir> <asks.json: [{ id, text, cap seconds, waitBefore? seconds }]>; build first with pnpm --filter desktop build')
const desktop = fileURLToPath(new URL('..', import.meta.url)), out = resolve(outArg)
const asks: Ask[] = JSON.parse(readFileSync(asksArg, 'utf8'))
const vault = join(out, 'scratch-vault'), profile = join(out, 'scratch-profile')
rmSync(vault, { recursive: true, force: true })
rmSync(profile, { recursive: true, force: true })
mkdirSync(profile, { recursive: true })
mkdirSync(vault, { recursive: true })
execFileSync('/bin/cp', ['-R', runtimes, join(profile, 'runtimes')])
writeFileSync(join(profile, 'settings.json'), JSON.stringify({ uiLanguage: 'ko', theme: 'light' }))
const env: Record<string, string> = { ...process.env as Record<string, string>, ENGRAM_USERDATA: profile, ENGRAM_ONBOARD_ROOT: vault, ENGRAM_HIDDEN: '1', ENGRAM_ENGINE: 'auto', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1' }
for (const key of ['ENGRAM_VAULT', 'CLAUDE_CONFIG_DIR', 'ENGRAM_CLAUDE_MODEL', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) delete env[key]
const app = await _electron.launch({ executablePath: createRequire(join(desktop, 'package.json'))('electron') as string, args: [join(desktop, 'out/main/index.js'), '--no-sandbox'], env, timeout: 120_000 })
const shot = async (name: string, page: Page): Promise<void> => {
  const png = await app.evaluate(async ({ BrowserWindow }, url) => (await BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'), page.url())
  writeFileSync(join(out, name), Buffer.from(png, 'base64'))
}
const WATCH = `(() => {
  const said = () => [...document.querySelectorAll('.bubble-msg.assistant')].filter(one => one.textContent.trim()).length
  const m = globalThis.__m = { t0: 0, base: 0, typing: null, first: null, lastChange: 0, said }
  new MutationObserver(() => {
    if (!m.t0) return
    const now = performance.now()
    m.lastChange = now
    if (m.typing === null && document.querySelector('[data-testid=bots-typing]')) m.typing = now - m.t0
    if (m.first === null && said() > m.base) m.first = now - m.t0
  }).observe(document.body, { subtree: true, childList: true, characterData: true })
})()`
const rows: { id: string; channel: string; sentAt: number; firstMs: number | null; doneMs: number | null; [key: string]: unknown }[] = []
try {
  let list: Page = await listWindow(app)
  if (await list.locator('[data-testid=onboarding]').count()) {
    await list.locator('[data-testid=onboard-ai-next]:not([disabled])').click({ timeout: 90_000 })
    await list.getByTestId('onboard-name').fill('윤재')
    await list.getByTestId('onboard-finish').click()
    await list.waitForTimeout(2500)
    list = await listWindow(app)
  }
  await list.locator('[data-testid=list-window]').waitFor({ timeout: 120_000 })
  const room: Page = await roomWindow(app)
  await room.getByTestId('bots-input').waitFor({ timeout: 60_000 })
  await room.waitForTimeout(Number(process.env['ENGRAM_MEASURE_SETTLE_MS'] ?? 4000))
  await room.evaluate(WATCH)
  const meter = <T>(read: string): Promise<T> => room.evaluate(`(m => (${read}))(globalThis.__m)`) as Promise<T>
  for (const ask of asks) {
    if (ask.waitBefore) await room.waitForTimeout(ask.waitBefore * 1000)
    await room.getByTestId('bots-input').fill(ask.text)
    const sentAt = await meter<number>('(Object.assign(m, { base: m.said(), typing: null, first: null, t0: performance.now() }), m.lastChange = m.t0, Date.now())')
    await room.getByTestId('bots-input').press('Enter')
    if (await room.waitForFunction('globalThis.__m.first !== null', null, { timeout: ask.cap * 1000 }).then(() => true, () => false)) await shot(`${ask.id}-first.png`, room)
    const started = Date.now()
    let done: number | null = null
    while (Date.now() - started < ask.cap * 1000) {
      const state = await meter<{ busy: boolean; idle: number; last: number }>('{ busy: !!document.querySelector(".bubble-stop"), idle: performance.now() - m.lastChange, last: m.lastChange - m.t0 }')
      if (!state.busy && state.idle >= 3000) { done = state.last; break }
      await room.waitForTimeout(250)
    }
    const seen = await meter<{ typing: number | null; first: number | null; bubbles: number }>('{ typing: m.typing, first: m.first, bubbles: m.said() - m.base }')
    await shot(`${ask.id}-done.png`, room)
    const tail = await room.evaluate<string>('[...document.querySelectorAll(".bubble-turn.theirs")].slice(-3).map(one => one.innerText).join("\\n---\\n").slice(-1500)')
    rows.push({ id: ask.id, channel: `bot-${decodeURIComponent(room.url().split('#room/')[1]!)}`, sentAt, ask: ask.text, typingMs: seen.typing && Math.round(seen.typing), firstMs: seen.first === null ? null : Math.round(seen.first), doneMs: done === null ? null : Math.round(done), bubbles: seen.bubbles, tail })
    console.log(JSON.stringify(rows.at(-1)).slice(0, 600))
  }
} finally {
  writeFileSync(join(out, 'measure.json'), JSON.stringify(rows, null, 1))
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 8000))])
  if (pid) try { process.kill(pid, 'SIGKILL') } catch { }
  const log = join(profile, 'logs', 'engram-main.log')
  const text = existsSync(log) ? readFileSync(log, 'utf8') : ''
  writeFileSync(join(out, 'engram-main.log'), text)
  writeFileSync(join(out, 'latency-table.md'), latencyTable(text))
  const fails = rows.length < asks.length ? [`measured ${rows.length} of ${asks.length} asks`, ...latencyFails(rows, text)] : latencyFails(rows, text)
  writeFileSync(join(out, 'verdict.txt'), `VERDICT: ${fails.length ? 'fail' : 'pass'}\n${fails.join('\n')}\n`)
  if (fails.length) process.exitCode = 1
  rmSync(join(profile, 'runtimes'), { recursive: true, force: true })
}
