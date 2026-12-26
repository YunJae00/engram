import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { windowPng } from './navigation.js'
import { assign, flicker, handBack, NO_ERROR, peerWorld, say, visibleRows, watchRows, type Step } from './peer-world.js'
import { roomWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/ux-flow/shots/visual/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const ASKED = '다음 배포 버전 번호 Codebase한테 확인 좀 부탁해'
const FIRST = 'Codebase한테 물어볼게요.'
const SENT = 'Codebase한테 보냈어요.'
const BRIEF = '다음 배포 버전 번호 확인'
const BACK = '다음 배포는 0.8.154예요.'
const RESULT = 'Codebase가 확인해 왔어요. 다음 배포는 0.8.154예요.'
const lead = (...after: Step[]): Step[] => [{ say: FIRST }, assign({ who: 'Codebase', brief: BRIEF }), ...after]
const LOOKING = '전에 나눈 얘기 살펴보는 중'
const part = (ms: number): Step[] => [{ say: '버전 볼게요.' }, { tool: 'search_memory', args: { query: '배포 버전' } }, { wait: ms }, handBack(BACK, 'https://release.example/next')]

async function shot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true })
  await windowPng(app!, page, `${SHOTS}${name}.png`)
}

test('a delegation shows one first line in the asking room and the teammate on the status line, the result lands under it, and the other room keeps one request line with what it handed back', async () => {
  const world = await peerWorld('e2e-flow-delegate', ['Marketer', 'Codebase'], {
    Marketer: [lead({ say: SENT }), [{ say: RESULT }]],
    Codebase: [part(5000)],
  })
  app = await world.launch()
  const { Marketer: sender, Codebase: receiver } = world.bots
  const page = await roomWindow(app, sender!.id)
  const rows = watchRows(page)
  const mine = await say(app, sender!, ASKED)
  await shot(mine, 's1-delegate-01-enter')
  await mine.waitForTimeout(2000)
  await shot(mine, 's1-delegate-02-2s')
  await expect(mine.getByTestId('activity-label')).toHaveText(LOOKING, { timeout: 20_000 })
  await expect(mine.getByTestId('activity-names')).toHaveText('Codebase')
  expect(await visibleRows(mine)).toEqual([`나:${ASKED}`, `봇:${FIRST}`])
  await shot(mine, 's1-delegate-03-item')
  await expect.poll(() => visibleRows(mine), { timeout: 30_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`, `봇:${RESULT}`])
  await expect(mine.getByTestId('bots-typing')).toHaveCount(0)
  await shot(mine, 's1-delegate-04-result')
  expect(flicker(await rows())).toEqual([])
  const theirs = await roomWindow(app, receiver!.id)
  await expect.poll(() => visibleRows(theirs), { timeout: 10_000 }).toEqual(['기록:Marketer가 맡긴 일', `봇:${BACK}`])
  await expect(theirs.locator('.bubble-msg.user')).toHaveCount(0)
  await shot(theirs, 's1-delegate-05-receiver')
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})

test('another question asked while the work is out is answered at once, and no row above it moves', async () => {
  const world = await peerWorld('e2e-flow-aside', ['Marketer', 'Codebase'], {
    Marketer: [lead({ say: SENT }), [{ say: '창고 열쇠는 경비실에 맡겨 뒀어요.' }], [{ say: RESULT }]],
    Codebase: [part(9000)],
  })
  app = await world.launch()
  const { Marketer: sender, Codebase: receiver } = world.bots
  const page = await roomWindow(app, sender!.id)
  const rows = watchRows(page)
  const mine = await say(app, sender!, ASKED)
  await shot(mine, 's2-aside-01-enter')
  await expect.poll(() => visibleRows(mine), { timeout: 20_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`])
  await expect(mine.getByTestId('activity-names')).toContainText('Codebase')
  await shot(mine, 's2-aside-02-item')
  await say(app, sender!, '창고 열쇠 누가 갖고 있어?')
  await expect.poll(() => visibleRows(mine), { timeout: 20_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`, '나:창고 열쇠 누가 갖고 있어?', '봇:창고 열쇠는 경비실에 맡겨 뒀어요.'])
  await shot(mine, 's2-aside-03-answered')
  await expect.poll(() => visibleRows(mine), { timeout: 30_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`, '나:창고 열쇠 누가 갖고 있어?', '봇:창고 열쇠는 경비실에 맡겨 뒀어요.', `봇:${RESULT}`])
  await shot(mine, 's2-aside-04-result')
  expect(flicker(await rows())).toEqual([])
  const theirs = await roomWindow(app, receiver!.id)
  await expect.poll(() => visibleRows(theirs), { timeout: 10_000 }).toEqual(['기록:Marketer가 맡긴 일', `봇:${BACK}`])
  await shot(theirs, 's2-aside-05-receiver')
})

test('stop while the work is out stops it with one line, the status line leaves, and the other room keeps one request line', async () => {
  const world = await peerWorld('e2e-flow-stop', ['Marketer', 'Codebase'], {
    Marketer: [lead({ say: SENT }), [{ say: RESULT }]],
    Codebase: [part(20_000)],
  })
  app = await world.launch()
  const { Marketer: sender, Codebase: receiver } = world.bots
  const page = await roomWindow(app, sender!.id)
  const rows = watchRows(page)
  const mine = await say(app, sender!, ASKED)
  await shot(mine, 's3-stop-01-enter')
  await expect.poll(() => visibleRows(mine), { timeout: 20_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`])
  await expect(mine.getByTestId('activity-names')).toContainText('Codebase')
  await shot(mine, 's3-stop-02-item')
  await say(app, sender!, '멈춰')
  await expect.poll(() => visibleRows(mine), { timeout: 10_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`, '나:멈춰', '봇:멈췄어요.'])
  await expect(mine.getByTestId('bots-typing')).toHaveCount(0)
  await shot(mine, 's3-stop-03-stopped')
  await mine.waitForTimeout(3000)
  expect(await visibleRows(mine)).toEqual([`나:${ASKED}`, `봇:${FIRST}`, '나:멈춰', '봇:멈췄어요.'])
  expect(flicker(await rows())).toEqual([])
  const theirs = await roomWindow(app, receiver!.id)
  await expect.poll(() => visibleRows(theirs), { timeout: 10_000 }).toEqual(['기록:Marketer가 맡긴 일'])
  await expect(theirs.locator('.bubble-msg.user')).toHaveCount(0)
  await shot(theirs, 's3-stop-04-receiver')
})

test('a delegating turn that ends with a call still open is not run again, also after a reload', async () => {
  const world = await peerWorld('e2e-flow-open-call', ['Marketer', 'Codebase'], {
    Marketer: [[{ say: FIRST }, { ...assign({ who: 'Codebase', brief: BRIEF }), detach: true as const }], [{ say: SENT }]],
    Codebase: [part(20_000)],
  })
  app = await world.launch()
  const { Marketer: sender } = world.bots
  const mine = await say(app, sender!, ASKED)
  await expect.poll(() => visibleRows(mine), { timeout: 20_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`])
  await expect(mine.getByTestId('activity-names')).toContainText('Codebase')
  await mine.waitForTimeout(3000)
  expect(await visibleRows(mine)).toEqual([`나:${ASKED}`, `봇:${FIRST}`])
  await mine.reload()
  await expect.poll(() => visibleRows(mine), { timeout: 20_000 }).toEqual([`나:${ASKED}`, `봇:${FIRST}`])
  await expect(mine.getByTestId('activity-names')).toContainText('Codebase')
  await expect(mine.getByText(SENT)).toHaveCount(0)
})

test('a bot named with @ in a 1:1 room works through the room\'s own bot: one first line, its name on the status line, one result here, and only the request line with its answer in the named bot\'s room', async () => {
  const MENTION = '@Codebase 지난주 머지된 브랜치 개수 세어 줘'
  const COUNTED = 'Codebase가 세어 왔어요. 지난주엔 브랜치 7개가 머지됐어요.'
  const world = await peerWorld('e2e-flow-mention', ['Marketer', 'Codebase'], {
    Marketer: [[{ say: FIRST }, assign({ who: 'Codebase', brief: '지난주 머지된 브랜치 세기' }), { say: SENT }], [{ say: COUNTED }]],
    Codebase: [[{ say: '머지 기록 볼게요.' }, { tool: 'search_memory', args: { query: '머지' } }, { wait: 5000 }, handBack('지난주엔 브랜치 7개가 머지됐어요.', 'https://git.example/merged')]],
  })
  app = await world.launch()
  const { Marketer: sender, Codebase: receiver } = world.bots
  const page = await roomWindow(app, sender!.id)
  const rows = watchRows(page)
  const mine = await say(app, sender!, MENTION)
  await shot(mine, 's4-mention-01-enter')
  await expect(mine.getByTestId('activity-label')).toHaveText(LOOKING, { timeout: 20_000 })
  await expect(mine.getByTestId('activity-names')).toHaveText('Codebase')
  expect(await visibleRows(mine)).toEqual([`나:${MENTION}`, `봇:${FIRST}`])
  await shot(mine, 's4-mention-02-item')
  await expect.poll(() => visibleRows(mine), { timeout: 30_000 }).toEqual([`나:${MENTION}`, `봇:${FIRST}`, `봇:${COUNTED}`])
  await shot(mine, 's4-mention-03-result')
  expect(flicker(await rows())).toEqual([])
  const theirs = await roomWindow(app, receiver!.id)
  await expect.poll(() => visibleRows(theirs), { timeout: 10_000 }).toEqual(['기록:Marketer가 맡긴 일', '봇:지난주엔 브랜치 7개가 머지됐어요.'])
  await expect(theirs.locator('.bubble-msg.user')).toHaveCount(0)
  await shot(theirs, 's4-mention-04-receiver')
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})
