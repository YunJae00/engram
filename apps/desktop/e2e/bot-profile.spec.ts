import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { addBotTask, appendBotTurn, noteRuns, saveArtifact } from 'core'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, settleAnimations, windowPng } from './navigation.js'
import { NO_ERROR, peerWorld, say, visibleRows } from './peer-world.js'
import { listWindow } from './room-window.mjs'

const SHOTS = join(fileURLToPath(new URL('../../../tmp/', import.meta.url)), 'factory/sessions/parity/shots/impl')
const KEPT = '유약은 두 번 바른다'
let app: ElectronApplication | undefined
test.afterAll(async () => { await closeTestApp(app) })

const farFromNow = (minute: number) => {
  const hour = (new Date().getHours() + 12) % 24
  return { hour, minute, label: `${hour < 12 ? '오전' : '오후'} ${hour % 12 || 12}:${String(minute).padStart(2, '0')}` }
}
const items = (sheet: Locator, part: string): Promise<string[]> => sheet.getByTestId(part).locator('li').evaluateAll(rows => rows.map(row => (row as HTMLElement).innerText.replace(/\s+/g, ' ').trim()))
async function profileOf(list: Page, name: string): Promise<Locator> {
  await list.getByTestId('list-section-mine').locator('.list-row', { hasText: name }).locator('.list-row-face').click()
  const sheet = list.getByTestId('profile-sheet')
  await expect(sheet.getByTestId('profile-files')).toBeVisible()
  return sheet
}

test('a bot\'s profile shows what it remembers, its routines and the files it made; a fact said and dropped in chat comes and goes there; a rename by chat shows at once; nothing on the profile is a field', async () => {
  const world = await peerWorld('e2e-bot-profile', ['도예가'], {
    도예가: [
      [{ tool: 'keep_in_mind', args: { kind: 'how', scope: 'this bot', facts: [KEPT] } }, { say: '두 번 바를게요.' }],
      [{ tool: 'keep_in_mind', args: { kind: 'how', replaces: [KEPT] } }, { say: '알겠어요.' }],
      [{ tool: 'team', args: { rename: [{ who: '도예가', name: '물레' }] } }, { say: '이제 물레예요.' }],
    ],
  })
  const potter = world.bots['도예가']!
  const at = farFromNow(30)
  const kiln = await addBotTask(world.paths, potter.id, { name: '가마 점검', goal: '가마 온도 기록 정리', schedule: { days: [2, 4], hour: at.hour, minute: at.minute } })
  await noteRuns(world.paths, [{ task: kiln.id, bot: potter.id, what: '가마 점검', at: new Date(Date.now() - 3_600_000).toISOString(), state: 'done' }])
  const made = await saveArtifact(join(world.paths.cache, 'artifacts'), '가마일지.md', Buffer.from('# 가마일지\n\n화요일 1230도'))
  await appendBotTurn(world.paths, potter.id, { role: 'assistant', text: '가마일지 만들었어요.', at: new Date(Date.now() - 7_200_000).toISOString(), files: [{ name: '가마일지.md', href: made.artifact }] })
  app = await world.launch()

  const room = await say(app, potter, '유약은 두 번 바르는 걸로 해 줘')
  await expect(room.getByText('두 번 바를게요.')).toBeVisible({ timeout: 45_000 })
  const list = await listWindow(app)
  let sheet = await profileOf(list, '도예가')
  await expect.poll(() => items(sheet, 'profile-facts')).toEqual([KEPT])
  expect(await items(sheet, 'profile-routines')).toEqual([expect.stringMatching(new RegExp(`^가마 온도 기록 정리 매주 화, 목 ${at.label} · 최근 .+ 끝남$`))])
  expect(await items(sheet, 'profile-files')).toEqual(['가마일지.md'])
  await expect(sheet.locator('input, textarea, select, [contenteditable]')).toHaveCount(0)
  await expect(sheet.getByTestId('bot-rename')).toHaveCount(0)
  await settleAnimations(list.locator('.sheet-scrim'))
  await mkdir(SHOTS, { recursive: true })
  await writeFile(join(SHOTS, 'B8-1-profile.png'), await windowPng(app, list))
  await sheet.getByRole('button', { name: '가마일지.md' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(room.getByTestId('work-panel').getByTestId('work-doc')).toHaveText('가마일지화요일 1230도')
  await expect(list.getByTestId('main-room').getByTestId('work-panel')).toHaveCount(0)

  await room.getByTestId('bots-input').fill('유약 얘기는 잊어 줘')
  await room.getByTestId('bots-input').press('Enter')
  await expect(room.getByText('알겠어요.')).toBeVisible({ timeout: 45_000 })
  await room.getByTestId('room-head').locator('.room-chip').click()
  sheet = room.getByTestId('profile-sheet')
  await expect(sheet.getByTestId('profile-facts')).toHaveText('기억하는 것아직 없어요.')
  await expect(sheet.locator('input, textarea, select, [contenteditable]')).toHaveCount(0)
  await room.keyboard.press('Escape')

  await room.getByTestId('bots-input').fill('이름을 물레로 바꿔 줘')
  await room.getByTestId('bots-input').press('Enter')
  await expect(room.getByText('이제 물레예요.')).toBeVisible({ timeout: 45_000 })
  await expect(room.getByTestId('room-head').locator('.room-chip')).toHaveText('물레')
  await expect(list.getByTestId('list-section-mine').locator('.list-row', { hasText: '물레' })).toHaveCount(1)
  await expect(list.getByTestId('list-section-mine').locator('.list-row', { hasText: '도예가' })).toHaveCount(0)
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
})

test('a routine paused by chat reads 꺼 둠 on its profile; resumed it is on again, each change one bubble though a sentence was written before it; run now gives one line and then the routine\'s own result in the same room', async () => {
  const world = await peerWorld('e2e-routine-chat', ['정원사'], {})
  const gardener = world.bots['정원사']!
  const at = farFromNow(15)
  const soil = await addBotTask(world.paths, gardener.id, { name: '흙 확인', goal: '베란다 화분 흙 마름 확인', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: at.hour, minute: at.minute } })
  const act = (action: string) => ({ tool: 'schedule', args: { action, id: soil.id } })
  app = await world.launch({
    정원사: [
      [{ say: '잠깐 멈춰 둘게요.' }, act('pause'), { say: '흙 확인은 꺼 둘게요.' }],
      [{ say: '바로 켤게요.' }, act('resume'), { say: '다시 켰어요.' }],
      [act('run'), { say: '지금 한 번 볼게요.' }],
      [{ say: '흙이 말랐어요. 오늘 물 주세요.' }],
    ],
  })
  const routine = new RegExp(`^베란다 화분 흙 마름 확인 매일 ${at.label}`)
  const room = await say(app, gardener, '흙 확인 잠깐 멈춰 둬')
  await expect(room.getByText('흙 확인은 꺼 둘게요.')).toBeVisible({ timeout: 45_000 })
  const list = await listWindow(app)
  let sheet = await profileOf(list, '정원사')
  expect(await items(sheet, 'profile-routines')).toEqual([expect.stringMatching(new RegExp(`${routine.source} · 꺼 둠$`))])
  await list.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)

  await room.getByTestId('bots-input').fill('흙 확인 다시 켜 줘')
  await room.getByTestId('bots-input').press('Enter')
  await expect(room.getByText('다시 켰어요.')).toBeVisible({ timeout: 45_000 })
  sheet = await profileOf(list, '정원사')
  expect(await items(sheet, 'profile-routines')).toEqual([expect.stringMatching(new RegExp(`${routine.source}$`))])
  await list.keyboard.press('Escape')

  await room.getByTestId('bots-input').fill('흙 확인 지금 한 번 해 줘')
  await room.getByTestId('bots-input').press('Enter')
  await expect(room.getByText('흙이 말랐어요. 오늘 물 주세요.')).toBeVisible({ timeout: 45_000 })
  await expect.poll(() => visibleRows(room.getByTestId('bots-thread'))).toEqual(['나:흙 확인 잠깐 멈춰 둬', '봇:흙 확인은 꺼 둘게요.', '나:흙 확인 다시 켜 줘', '봇:다시 켰어요.', '나:흙 확인 지금 한 번 해 줘', '봇:지금 한 번 볼게요.', '나:예약해 둔 요청 베란다 화분 흙 마름 확인', '봇:흙이 말랐어요. 오늘 물 주세요.'])
  await settleAnimations(room.getByTestId('bots-thread'))
  await mkdir(SHOTS, { recursive: true })
  await writeFile(join(SHOTS, 'B9-1-run-now.png'), await windowPng(app, room))
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
})
