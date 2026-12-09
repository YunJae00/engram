import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type Page } from '@playwright/test'
import { listWindow, roomWindow } from '../e2e/room-window.mjs'
import { latencyTable } from './latency-table.mts'

interface Ask { id: string; text: string; cap: number; waitBefore?: number }
const [outArg, asksArg] = process.argv.slice(2)
const runtimes = process.env['ENGRAM_MEASURE_RUNTIMES']
if (!outArg || !runtimes || !existsSync(runtimes)) throw new Error('usage: ENGRAM_MEASURE_RUNTIMES=<a userData runtimes folder> measure-room.mts <outdir> [asks.json]; build first with pnpm --filter desktop build')
const desktop = fileURLToPath(new URL('..', import.meta.url)), out = resolve(outArg)
const asks: Ask[] = asksArg ? JSON.parse(readFileSync(asksArg, 'utf8')) : [
  { id: 'first-greeting', text: '좋은 아침이에요, 오늘도 잘 부탁해요', cap: 60 },
  { id: 'open-question', text: '안녕, 오늘 뭐부터 하면 좋을까?', cap: 60 },
  { id: 'simple-fact', text: '삼각형 내각의 합은 몇 도야?', cap: 60 },
  { id: 'thanks', text: '고마워', cap: 60 },
  { id: 'fact-after-idle', text: '1년은 몇 초야?', cap: 60, waitBefore: 75 },
  { id: 'remember', text: '나 다음 달부터 화요일마다 재택이야', cap: 60 },
  { id: 'table-known', text: '서울, 부산, 대구, 인천, 광주 인구를 아는 대로 표로 정리해줘. 검색은 하지 말고, 도시 / 인구 / 기준 연도 / 비고 네 칸으로', cap: 90 },
  { id: 'long-markdown', text: '신입 사원 온보딩 체크리스트를 제목, 굵은 소제목이 있는 목록, 짧은 코드 블록 예시 하나 넣어서 정리해줘', cap: 120 },
  { id: 'build-doc', text: '회의록 양식을 워드 파일로 하나 만들어줘', cap: 180 },
]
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
  const said = () => [...document.querySelectorAll('.bubble-msg.assistant, .bot-work-line.said')].filter(one => one.textContent.trim()).length
  const m = globalThis.__m = { t0: 0, base: 0, typing: null, first: null, lastChange: 0, said }
  new MutationObserver(() => {
    if (!m.t0) return
    const now = performance.now()
    m.lastChange = now
    if (m.typing === null && document.querySelector('[data-testid=bots-typing]')) m.typing = now - m.t0
    if (m.first === null && said() > m.base) m.first = now - m.t0
  }).observe(document.body, { subtree: true, childList: true, characterData: true })
})()`
const rows: Record<string, unknown>[] = []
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
    await meter('(Object.assign(m, { base: m.said(), typing: null, first: null, t0: performance.now() }), m.lastChange = m.t0)')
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
    rows.push({ id: ask.id, ask: ask.text, typingMs: seen.typing && Math.round(seen.typing), firstMs: seen.first && Math.round(seen.first), doneMs: done && Math.round(done), bubbles: seen.bubbles, tail })
    console.log(JSON.stringify(rows.at(-1)).slice(0, 600))
  }
} finally {
  writeFileSync(join(out, 'measure.json'), JSON.stringify(rows, null, 1))
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 8000))])
  if (pid) try { process.kill(pid, 'SIGKILL') } catch { }
  const log = join(profile, 'logs', 'engram-main.log')
  if (existsSync(log)) { writeFileSync(join(out, 'engram-main.log'), readFileSync(log)); writeFileSync(join(out, 'latency-table.md'), latencyTable(readFileSync(log, 'utf8'))) }
  rmSync(join(profile, 'runtimes'), { recursive: true, force: true })
}
