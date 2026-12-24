import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { changeRooms, newRoom } from 'core'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { windowPng } from './navigation.js'
import { assign, flicker, NO_ERROR, peerWorld, say, visibleRows, watchRows } from './peer-world.js'
import { listWindow, roomWindow } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/people-ux/shots/impl/', import.meta.url))
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

async function shot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true })
  await windowPng(app!, page, `${SHOTS}${name}.png`)
}

test('asked through one member, it answers for itself and names the others, and each of them answers as its own card', async () => {
  const world = await peerWorld('e2e-people-group', ['가람', '나린', '다솜'], {
    가람: [[{ say: '저는 일정이랑 할 일 정리를 잘해요. @나린 @다솜 둘도 직접 말해 줘요.' }]],
    나린: [[{ say: '저는 자료 찾아서 링크 붙이는 걸 잘해요.' }]],
    다솜: [[{ say: '저는 표랑 문서 만드는 걸 잘해요.' }]],
  })
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom(['가람', '나린', '다솜'].map(name => world.bots[name]!.id), bots); rooms.push(one); return one })
  const id = made.ok ? made.value.id : ''
  app = await world.launch()
  const page = await roomWindow(app, id)
  const rows = watchRows(page)
  const input = page.getByTestId('bots-input')
  await input.fill('@가람 너네 각자 뭐 잘해?')
  await input.press('Enter')
  await expect.poll(() => visibleRows(page), { timeout: 40_000 }).toEqual(['나:@가람 너네 각자 뭐 잘해?', '봇:저는 일정이랑 할 일 정리를 잘해요. @나린 @다솜 둘도 직접 말해 줘요.', '봇:저는 자료 찾아서 링크 붙이는 걸 잘해요.', '봇:저는 표랑 문서 만드는 걸 잘해요.'])
  await expect(page.locator('.bubble-speaker')).toHaveText(['가람', '나린', '다솜'])
  await shot(page, 'group-each-answers')
  expect(flicker(await rows())).toEqual([])
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})

test('the row for work handed over reads how its part ended while the asking bot still writes the result, and stays as it is when the result lands', async () => {
  const world = await peerWorld('e2e-people-owed', ['test', 'Openus'], {
    test: [[{ say: 'Openus한테 배편 찾아오라고 할게요.' }, assign({ who: 'Openus', brief: '내일 묵호 배편' })], [{ wait: 6000 }, { say: '묵호 첫 배는 여덟 시 반에 떠요. [운항표](https://ferry.example/mukho)' }]],
    Openus: [[{ tool: 'hand_back', args: { items: [{ text: '묵호 첫 배 08:30', sources: ['https://ferry.example/mukho'] }], status: 'partial' } }]],
  })
  app = await world.launch()
  const asker = world.bots['test']!
  const page = await say(app, asker, '@Openus 내일 묵호 배편 찾아오라고 해줘')
  const rows = watchRows(page)
  await expect.poll(() => visibleRows(page), { timeout: 20_000 }).toEqual(['나:@Openus 내일 묵호 배편 찾아오라고 해줘', '봇:Openus한테 배편 찾아오라고 할게요.', '항목:Openus·일부만 했어요'])
  await page.waitForTimeout(3000)
  expect(await visibleRows(page)).toEqual(['나:@Openus 내일 묵호 배편 찾아오라고 해줘', '봇:Openus한테 배편 찾아오라고 할게요.', '항목:Openus·일부만 했어요'])
  await shot(page, 'delegation-still-working')
  await expect.poll(() => visibleRows(page), { timeout: 30_000 }).toEqual(['나:@Openus 내일 묵호 배편 찾아오라고 해줘', '봇:Openus한테 배편 찾아오라고 할게요.', '항목:Openus·일부만 했어요', '봇:묵호 첫 배는 여덟 시 반에 떠요. 운항표'])
  await shot(page, 'delegation-result')
  expect(flicker(await rows())).toEqual([])
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})

test('the group pick sheet centres each row\'s box, face and name, the box is 16 px, and every bot has its own colour', async () => {
  const world = await peerWorld('e2e-people-sheet', ['Openus', 'ㅅㄷㄴㅅ', 'tset', 'test'], {})
  app = await world.launch()
  const page = await listWindow(app)
  await shot(page, 'list-avatars')
  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-new-group').click()
  const sheet = page.getByTestId('group-sheet')
  for (const name of ['Openus', 'test']) await sheet.getByTestId(`group-pick-${world.bots[name]!.id}`).click()
  const rings = await sheet.locator('.group-pick-row').evaluateAll(all => all.flatMap(row => [row, row.querySelector('input')!]).map(one => `${getComputedStyle(one).outlineStyle} ${getComputedStyle(one).boxShadow}`))
  expect(rings.length).toBeGreaterThanOrEqual(8)
  expect(rings.filter(one => one !== 'none none')).toEqual([])
  await shot(page, 'group-sheet')
  await page.keyboard.press('Shift+Tab')
  expect(await sheet.locator('.group-pick-row input:focus').evaluate(one => getComputedStyle(one).outlineStyle)).toBe('solid')
  const rows = await sheet.locator('.group-pick-row').evaluateAll(all => all.map(row => {
    const box = row.getBoundingClientRect(), mid = (one: Element | null) => { const r = one!.getBoundingClientRect(); return r.top + r.height / 2 }
    const input = row.querySelector('input')!
    return { off: Math.max(...[input, row.querySelector('.avatar'), row.querySelector('.group-pick-name')].map(one => Math.abs(mid(one) - (box.top + box.height / 2)))), size: [input.getBoundingClientRect().width, input.getBoundingClientRect().height], hue: row.querySelector('.avatar')!.getAttribute('data-hue') }
  }))
  expect(rows.length).toBeGreaterThanOrEqual(4)
  for (const row of rows) { expect(row.off).toBeLessThanOrEqual(2); expect(row.size).toEqual([16, 16]); expect(row.hue).toMatch(/^[0-7]$/) }
})
