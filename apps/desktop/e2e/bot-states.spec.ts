import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { appendBotTurn, changeRooms, newRoom, type Bot } from 'core'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { assign, peerWorld } from './peer-world.js'
import { windowPng } from './navigation.js'
import { listWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

const stateOf = (face: Locator): Promise<string | null> => face.getAttribute('data-state')

test('each bot\'s face carries its one state on its list row, the room head and the group\'s member strip, the status line above the input names the bot at work, and the thread draws no face for it', async () => {
  const world = await peerWorld('e2e-bot-states', ['하람', '도경', '바다', '은솔', '누리', '지우'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '망원동 꽃집 여는 시간 찾기' })]],
    도경: [[{ say: '꽃집 볼게요.' }, { tool: 'search_memory', args: { query: '꽃집' } }, { wait: 120_000 }]],
    바다: [[{ wait: 120_000 }]],
  })
  const later = new Date(Date.now() + 60 * 60_000).toISOString(), before = new Date(Date.now() - 60_000).toISOString()
  const [first, worker, thinker, asker, stuck, finisher] = ['하람', '도경', '바다', '은솔', '누리', '지우'].map(name => { const bot = world.bots[name]; if (!bot) throw new Error(name); return bot }) as [Bot, Bot, Bot, Bot, Bot, Bot]
  await appendBotTurn(world.paths, asker.id, { role: 'user', text: '주말 모임 장소 골라줘', at: before })
  await appendBotTurn(world.paths, asker.id, { role: 'assistant', text: '어디가 좋을지 골라 주세요.', at: before, options: ['연남동', '성수동'] })
  await appendBotTurn(world.paths, stuck.id, { role: 'user', text: '영수증 정리해줘', at: before })
  await appendBotTurn(world.paths, stuck.id, { role: 'assistant', text: '', at: before, error: true })
  await appendBotTurn(world.paths, finisher.id, { role: 'user', text: '우산 챙겨야 할까?', at: before })
  await appendBotTurn(world.paths, finisher.id, { role: 'assistant', text: '오늘은 안 챙겨도 돼요.', at: later })
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom([worker.id, asker.id, finisher.id], bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value
  app = await world.launch()
  const list = await listWindow(app)
  const pane = list.locator('[data-testid=main-room]')
  const rowFace = (id: string) => list.getByTestId(`list-row-${id}`).locator('.avatar').first()
  const open = async (id: string): Promise<Page> => { await list.getByTestId(`list-row-${id}`).click(); await pane.locator(`[data-room="${id}"]`).waitFor({ state: 'attached' }); return list }
  await open(first.id)
  await pane.getByTestId('bots-input').fill('망원동 꽃집 몇 시에 여는지 도경한테 알아봐 줘')
  await pane.getByTestId('bots-input').press('Enter')
  await expect(pane.getByTestId('activity-names')).toHaveText('도경', { timeout: 30_000 })
  await open(thinker.id)
  await pane.getByTestId('bots-input').fill('이번 달 지출 정리해줘')
  await pane.getByTestId('bots-input').press('Enter')
  await expect(pane.getByTestId('bots-typing')).toHaveText('바다 입력 중', { timeout: 30_000 })
  await expect(pane.getByTestId('bots-thread').locator('.bubble-turn.live, .avatar[data-state="thinking"], .avatar[data-state="working"]')).toHaveCount(0)
  await expect(pane.getByTestId('room-head').locator('.avatar')).toHaveAttribute('data-state', 'thinking')
  await expect.poll(async () => ({
    thinking: await stateOf(rowFace(thinker.id)),
    working: await stateOf(rowFace(worker.id)),
    waiting: await stateOf(rowFace(asker.id)),
    blocked: await stateOf(rowFace(stuck.id)),
    done: await stateOf(rowFace(finisher.id)),
    idle: await stateOf(rowFace(first.id)),
  }), { timeout: 30_000 }).toEqual({ thinking: 'thinking', working: 'working', waiting: 'waiting', blocked: 'blocked', done: 'done', idle: 'idle' })
  await expect(list.getByTestId(`list-row-${thinker.id}`).locator('.list-row-main')).toContainText('생각하는 중')
  await mkdir(SHOTS, { recursive: true })
  await writeFile(`${SHOTS}B2-1-list-states.png`, await windowPng(app, list))
  expect(await list.evaluate(() => document.getAnimations().filter(one => one instanceof CSSAnimation && (one.effect as KeyframeEffect).target?.closest('.list-row') && !(one.effect as KeyframeEffect).target!.closest('.avatar')).map(one => `${(one as CSSAnimation).animationName} ${(one.effect as KeyframeEffect).target!.className}`))).toEqual([])
  for (const [id, state] of [[worker.id, 'working'], [asker.id, 'waiting'], [stuck.id, 'blocked']] as const) {
    await open(id)
    await expect(pane.getByTestId('room-head').locator('.avatar')).toHaveAttribute('data-state', state)
  }
  await list.getByTestId(`list-row-${group.id}`).click()
  await pane.locator(`[data-room="${group.id}"]`).waitFor({ state: 'attached' })
  const strip = pane.getByTestId('member-strip')
  await expect.poll(async () => [await stateOf(strip.getByTestId(`member-${worker.id}`).locator('.avatar')), await stateOf(strip.getByTestId(`member-${asker.id}`).locator('.avatar'))]).toEqual(['working', 'waiting'])
  await writeFile(`${SHOTS}B2-2-group-head.png`, await windowPng(app, list))
  await strip.getByTestId(`member-${worker.id}`).hover()
  const hover = await list.getByTestId(`list-row-${worker.id}`).locator('.list-row-main').getAttribute('title')
  expect(hover).toMatch(/^도경, \S/)
  await expect(strip.getByTestId(`member-${worker.id}`)).toHaveAttribute('title', hover!)
  await writeFile(`${SHOTS}B2-3-hover.png`, await windowPng(app, list))
  await open(worker.id)
  await expect(pane.getByTestId('request-brief').locator('p')).toHaveText(['망원동 꽃집 여는 시간 찾기'])
  await writeFile(`${SHOTS}B2-4-receiver-log.png`, await windowPng(app, list))
})
