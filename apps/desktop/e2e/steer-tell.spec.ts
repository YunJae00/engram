import { expect, test, type ElectronApplication } from '@playwright/test'
import { listTasks, openItems } from 'core'
import { assign, handBack, jobs, NO_ERROR, peerWorld, room, say } from './peer-world.js'
import { roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

test('a condition sent while four bots work reaches each of them where it is, and is on the one result\'s ask', async () => {
  const LINE = '주차장 있는 곳만 남겨 줘'
  const mate = (what: string) => [[{ say: `${what} 볼게요.` }, { wait: 9_000 }, handBack(`${what} 결과 {{heard}}`)]]
  const world = await peerWorld('e2e-steer-tell', ['하람', '도경', '은솔', '가온', '새벽'], {
    하람: [
      [{ say: '넷한테 나눠 맡길게요.' }, assign({ who: '도경', brief: '파주 북카페 찾기' }, { who: '은솔', brief: '양평 북카페 찾기' }, { who: '가온', brief: '가평 북카페 찾기' }, { who: '새벽', brief: '포천 북카페 찾기' })],
      [{ say: '주차 조건 넣을게요.' }, { tool: 'steer', args: { ask: '경기 북카페', tell: LINE } }],
      [{ say: '주차장 있는 북카페만 모았어요.' }],
    ],
    도경: mate('파주'), 은솔: mate('양평'), 가온: mate('가평'), 새벽: mate('포천'),
  })
  app = await world.launch()
  const lead = world.bots['하람']!
  const mine = await say(app, lead, '경기 북카페를 넷이 한 곳씩 맡아 찾아 줘')
  await expect.poll(async () => (await jobs(world.paths, lead))[0]?.team?.members.length, { timeout: 30_000 }).toBe(4)
  await expect.poll(async () => (await openItems(world.paths)).filter(item => item.kind === 'bot').map(item => item.state), { timeout: 30_000 }).toEqual(['claimed', 'claimed', 'claimed', 'claimed'])
  const input = mine.getByTestId('bots-input')
  await input.fill(LINE)
  await input.press('Enter')
  await expect(mine.getByText('주차 조건 넣을게요.', { exact: true })).toBeVisible({ timeout: 10_000 })
  await expect(mine.getByText('주차장 있는 북카페만 모았어요.')).toBeVisible({ timeout: 60_000 })
  await expect.poll(async () => (await room(world.paths, lead)).filter(line => line === '주차장 있는 북카페만 모았어요.'), { timeout: 20_000 }).toHaveLength(1)
  const [job] = await jobs(world.paths, lead)
  expect(job!.team!.ask).toContain(LINE)
  expect(job!.team!.members.map(m => [m.role, m.handBack?.items[0]?.text.includes(LINE)])).toEqual([['도경', true], ['은솔', true], ['가온', true], ['새벽', true]])
  for (const name of ['도경', '은솔', '가온', '새벽']) expect((await room(world.paths, world.bots[name]!)).join('\n')).not.toContain('결과')
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
  expect((await listTasks(world.paths)).filter(task => task.state === 'failed')).toEqual([])
})

test('a part taken off while its bot works stops that bot at once: its part is stored as stopped, its room shows the stopped caption, the asking room draws no card for it, and nothing of it reaches the one result', async () => {
  const mate = (what: string, ms: number) => [[{ say: `${what} 볼게요.` }, { wait: ms }, handBack(`${what} 결과`)]]
  const world = await peerWorld('e2e-steer-off', ['하람', '도경', '은솔', '가온'], {
    하람: [
      [{ say: '셋한테 나눠 맡길게요.' }, assign({ who: '도경', brief: '춘천 닭갈비집 찾기' }, { who: '은솔', brief: '원주 닭갈비집 찾기' }, { who: '가온', brief: '홍천 닭갈비집 찾기' })],
      [{ say: '홍천은 뺄게요.' }, { tool: 'steer', args: { ask: '춘천, 원주 닭갈비집', job: '가온', replace: [] } }],
      [{ say: '춘천이랑 원주만 모았어요.' }],
    ],
    도경: mate('춘천', 9_000), 은솔: mate('원주', 9_000), 가온: mate('홍천', 120_000),
  })
  app = await world.launch()
  const lead = world.bots['하람']!, off = world.bots['가온']!
  const mine = await say(app, lead, '강원도 닭갈비집을 셋이 한 곳씩 맡아 찾아 줘')
  await expect.poll(async () => (await jobs(world.paths, lead))[0]?.team?.members.length, { timeout: 30_000 }).toBe(3)
  await expect.poll(async () => (await openItems(world.paths)).filter(item => item.kind === 'bot').map(item => item.state), { timeout: 30_000 }).toEqual(['claimed', 'claimed', 'claimed'])
  const theirs = await roomWindow(app, off.id)
  const input = mine.getByTestId('bots-input')
  await input.fill('홍천은 빼 줘')
  await input.press('Enter')
  await expect.poll(async () => (await jobs(world.paths, lead))[0]!.team!.members.map(m => [m.role, m.ended]), { timeout: 10_000 }).toEqual([['도경', undefined], ['은솔', undefined], ['가온', 'stopped']])
  await expect.poll(async () => (await jobs(world.paths, off)).map(task => task.state), { timeout: 3_000 }).toEqual(['stopped'])
  await expect(theirs.getByTestId('sent-quiet')).toHaveText('멈췄어요', { timeout: 10_000 })
  await expect(mine.getByText('춘천이랑 원주만 모았어요.')).toBeVisible({ timeout: 60_000 })
  await expect(mine.getByTestId('bots-typing')).toHaveCount(0)
  await expect(mine.getByTestId('job-card')).toHaveCount(0)
  await expect.poll(async () => (await openItems(world.paths)).filter(item => item.kind === 'bot'), { timeout: 20_000 }).toEqual([])
  expect((await room(world.paths, off)).join('\n')).not.toContain('결과')
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
  expect((await listTasks(world.paths)).filter(task => task.state === 'failed')).toEqual([])
})
