import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault, loadBots, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { visibleRows } from './peer-world.js'

const TMP = join(fileURLToPath(new URL('../../../tmp', import.meta.url)))
const MAIN = fileURLToPath(new URL('../out/main/index.js', import.meta.url))

const ASK = '숙소조사 봇 만들어서 하카타역 근처 숙소 조사 시켜줘'
const BRIEF = '하카타역 근처 숙소 후보를 찾아줘'
const LINE = '숙소조사를 맡길게요.'
const FOUND = '하카타 호텔은 역에서 5분이에요.'
const RESULT = '숙소조사가 찾았어요. 하카타 호텔이 역에서 5분이에요.'

const script = (part: unknown[], result?: string) => JSON.stringify({
  turns: { Openus: [[
    { say: LINE },
    { tool: 'assign', args: { ask: '하카타역 근처 숙소', parts: [{ who: '숙소조사', brief: BRIEF }] } },
  ], ...result ? [[{ say: result }]] : []] },
  part,
})

const handBack = { tool: 'hand_back', args: { items: [{ text: FOUND, sources: ['https://stay.example/hakata'] }], status: 'done' } }

let app: ElectronApplication | undefined
const dirs: string[] = []

async function launch(part: unknown[], result?: string): Promise<{ list: Page; vault: string; profile: string }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-sent-')), profile = await mkdtemp(join(TMP, 'e2e-sent-profile-')), mock = await mkdtemp(join(TMP, 'e2e-sent-mock-'))
  dirs.push(vault, profile, mock)
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const lead = (await loadBots(paths)).find(bot => bot.primary)
  if (lead?.name !== 'Openus') throw new Error('the lead is Openus')
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'ko' }))
  await writeFile(join(mock, 'script.json'), script(part, result))
  await writeFile(join(mock, 'default.md'), '네.')
  app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock,
    ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(app)
  await expect(list.getByTestId('list-plus')).toBeEnabled()
  return { list, vault, profile }
}

async function relaunch(vault: string, profile: string): Promise<Page> {
  await closeTestApp(app)
  app = await electron.launch({ args: [MAIN, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'none',
    ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(app)
  await expect(list.getByTestId('list-plus')).toBeEnabled()
  return list
}

const watch = (page: Page) => page.evaluate(() => {
  const log: { kind: string; motion: string; names: string[] }[] = []
  ;(window as unknown as { sentMotion: typeof log }).sentMotion = log
  new MutationObserver(() => {
    for (const node of document.querySelectorAll<HTMLElement>('[data-testid=job-card], .list-row[data-motion]')) {
      const kind = node.getAttribute('data-testid') === 'job-card' ? 'marker' : 'row'
      const motion = node.getAttribute('data-motion') ?? (node.classList.contains('arrived') ? 'arrived' : '')
      const names = [...node.getAnimations()].map(one => (one as CSSAnimation).animationName)
      if (log.some(one => one.kind === kind && one.motion === motion && one.names.join() === names.join())) continue
      log.push({ kind, motion, names })
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-motion'] })
})

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test('a handover shows one first line, a status line that names the bot at work and a working row, draws no item, and keeps the brief and the answer in the other room and the result after a restart', async () => {
  const { list, vault, profile } = await launch([{ wait: 4000 }, handBack], RESULT)
  const room = list.locator('[data-testid=main-room]')
  await expect(room.getByTestId('bots-input')).toBeVisible()
  await watch(list)
  await room.getByTestId('bots-input').fill(ASK)
  await room.getByTestId('bots-input').press('Enter')
  const now = room.locator('.bots-write').getByTestId('bots-typing')
  await expect(now.getByTestId('activity-names')).toContainText('숙소조사', { timeout: 30_000 })
  await expect(now.getByTestId('activity-label')).toHaveText('작업 중')
  await expect(now).toHaveAttribute('role', 'status')
  await expect(room.getByTestId('bots-thread').getByTestId('bots-typing')).toHaveCount(0)
  await expect.poll(() => visibleRows(room)).toEqual([`나:${ASK}`, `봇:${LINE}`])
  const row = list.locator('.list-row').filter({ has: list.locator('.list-row-name', { hasText: /^숙소조사$/ }) })
  await expect(row).toBeVisible()
  const working = row.locator('[data-working]')
  await expect(working).toContainText('Openus가 맡긴 일')
  await expect(working).not.toContainText('하카타')
  await expect(row.getByTestId('list-unread')).toHaveCount(0)
  await expect(room.getByTestId('job-card')).toHaveCount(0)
  const motion = await list.evaluate(() => (window as unknown as { sentMotion: { kind: string; motion: string; names: string[] }[] }).sentMotion)
  expect(motion.some(one => one.kind === 'marker')).toBe(false)
  expect(motion.some(one => one.kind === 'row' && one.motion === 'enter')).toBe(true)
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${ASK}`, `봇:${LINE}`, `봇:${RESULT}`])
  await expect(now).toHaveCount(0)
  await expect(room.getByTestId('job-card')).toHaveCount(0)
  await row.click()
  await expect.poll(() => visibleRows(room)).toEqual(['기록:Openus가 맡긴 일', `봇:${FOUND}`])
  await expect(room.getByTestId('request-brief').locator('p')).toHaveText([BRIEF])
  await expect(room.getByTestId('request-answer')).toHaveText(FOUND)
  await expect(room.getByTestId('request-outcome')).toHaveCount(0)
  const caption = await room.getByTestId('request-line').innerText()
  expect(caption).not.toMatch(/\(/)
  expect(caption).not.toMatch(/파트|[0-9a-f]{8,}/)
  await list.locator('.list-row').filter({ has: list.locator('.list-row-name', { hasText: /^Openus$/ }) }).click()
  await expect.poll(() => visibleRows(room), { timeout: 30_000 }).toEqual([`나:${ASK}`, `봇:${LINE}`, `봇:${RESULT}`])
  await expect(room.getByTestId('job-card')).toHaveCount(0)
  const shown = await room.getByTestId('bots-thread').innerText()
  expect(shown).not.toMatch(/파트|\brunning\b|\bfailed\b|\bdone\b|waiting|[0-9a-f]{8,}/i)
  const again = await relaunch(vault, profile)
  const kept = again.locator('[data-testid=main-room]')
  await expect.poll(() => visibleRows(kept), { timeout: 30_000 }).toEqual([`나:${ASK}`, `봇:${LINE}`, `봇:${RESULT}`])
  await expect(kept.getByTestId('job-card')).toHaveCount(0)
})

test('a part that ends without a result reads 못 끝냈어요, never 실패, and its log line in the other room says once how it ended', async () => {
  const { list } = await launch([])
  const room = list.locator('[data-testid=main-room]')
  await room.getByTestId('bots-input').fill(ASK)
  await room.getByTestId('bots-input').press('Enter')
  const marker = room.getByTestId('job-row')
  await expect(marker).toHaveAttribute('data-state', 'failed', { timeout: 45_000 })
  await expect(marker.getByTestId('job-state')).toHaveText('못 끝냈어요')
  await expect(room.getByText('실패')).toHaveCount(0)
  await expect.poll(() => visibleRows(room)).toEqual([`나:${ASK}`, `봇:${LINE}`, '항목:숙소조사·못 끝냈어요'])
  await marker.getByRole('button').first().focus()
  await list.keyboard.press('Enter')
  await expect(marker.getByRole('button').first()).toHaveAttribute('aria-expanded', 'true')
  await expect(marker.getByTestId('job-brief').locator('p')).toHaveText([BRIEF])
  await list.locator('.list-row').filter({ has: list.locator('.list-row-name', { hasText: /^숙소조사$/ }) }).click()
  await expect.poll(() => visibleRows(room)).toEqual(['기록:Openus가 맡긴 일'])
  await expect(room.getByTestId('request-brief').locator('p')).toHaveText([BRIEF])
  await expect(room.getByTestId('request-outcome')).toHaveCount(1)
  await expect(room.getByTestId('request-outcome')).toHaveText('문제가 생겨서 끝내지 못했어요.')
  await expect(room.getByTestId('sent-quiet')).toHaveCount(0)
  await expect(room.getByText('실패')).toHaveCount(0)
  await expect(room.locator('.bubble-msg.assistant')).toHaveCount(0)
  const text = await room.getByTestId('request-outcome').innerText()
  expect(text).not.toMatch(/[A-Za-z]/)
})
