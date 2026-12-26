import { expect, test, type ElectronApplication } from '@playwright/test'
import { loadBots, readAudit, readLinks } from 'core'
import { ask, assign, handBack, jobs, NO_ERROR, peerWorld, room, say, visibleRows } from './peer-world.js'
import { roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

test('a bot that asks back the bot that handed it the work is refused as a loop, nothing new lands in the first room, and it answers by itself', async () => {
  const world = await peerWorld('e2e-peer-loop', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '성수동 자전거 수리점 찾기' })], [{ say: '도경이 한 곳 찾았어요.' }]],
    도경: [[{ say: '수리점 찾아볼게요.' }, ask('하람', '어느 동네인지 다시 알려 줘'), handBack('성수 자전거 수리점이 한 곳 있어요.')]],
  })
  app = await world.launch()
  const { 하람: sender, 도경: receiver } = world.bots
  const mine = await say(app, sender!, '성수동 자전거 수리점 도경한테 찾아 달라고 해')
  await expect(mine.getByText('도경이 한 곳 찾았어요.')).toBeVisible({ timeout: 45_000 })
  expect((await readLinks(world.paths)).log.map(one => [one.outcome, one.reason])).toEqual([['delivered', undefined], ['blocked', 'loop']])
  await expect.poll(() => room(world.paths, sender!), { timeout: 20_000 }).toEqual(['나>성수동 자전거 수리점 도경한테 찾아 달라고 해', '도경한테 맡길게요.', '→도경', '도경이 한 곳 찾았어요.'])
  await expect.poll(() => room(world.paths, receiver!)).toEqual(['하람>성수동 자전거 수리점 찾기'])
  await expect.poll(() => visibleRows(mine), { timeout: 20_000 }).toEqual(['나:성수동 자전거 수리점 도경한테 찾아 달라고 해', '봇:도경한테 맡길게요.', '봇:도경이 한 곳 찾았어요.'])
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})

test('the third bot of a chain cannot ask a fourth: the ask is refused for the hop limit and the fourth room stays empty', async () => {
  const world = await peerWorld('e2e-peer-hop', ['하람', '도경', '은솔', '채윤'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '한강 자전거길 공사 구간 알아보기' })], [{ say: '도경이 정리해 왔어요.' }]],
    도경: [[{ say: '은솔한테 물어볼게요.' }, ask('은솔', '반포 쪽 공사 구간 알려 줘')], [{ say: '반포 쪽 한 구간이 공사 중이에요.' }]],
    은솔: [[{ say: '공사 구간 볼게요.' }, ask('채윤', '잠원 쪽도 봐 줘'), handBack('반포 구간이 공사 중이에요.')]],
    채윤: [[{ say: '이 말은 나오면 안 돼요.' }]],
  })
  app = await world.launch()
  const { 하람: first, 도경: second, 은솔: third, 채윤: fourth } = world.bots
  const mine = await say(app, first!, '한강 자전거길 공사 구간 도경한테 알아봐 달라고 해')
  await expect(mine.getByText('도경이 정리해 왔어요.')).toBeVisible({ timeout: 60_000 })
  expect((await readLinks(world.paths)).log.filter(one => one.outcome === 'blocked').map(one => [one.from, one.to, one.reason])).toEqual([[third!.id, fourth!.id, 'hop']])
  expect(await room(world.paths, fourth!)).toEqual([])
  await expect.poll(() => room(world.paths, third!)).toEqual(['도경>반포 쪽 공사 구간 알려 줘'])
  await expect.poll(() => room(world.paths, second!)).toEqual(['하람>한강 자전거길 공사 구간 알아보기', '→은솔'])
  await expect.poll(() => visibleRows(mine), { timeout: 20_000 }).toEqual(['나:한강 자전거길 공사 구간 도경한테 알아봐 달라고 해', '봇:도경한테 맡길게요.', '봇:도경이 정리해 왔어요.'])
  await expect.poll(async () => (await jobs(world.paths, third!)).map(task => task.from?.hop)).toEqual([2])
})

test('seven asks from one bot to another inside an hour: six requests land in the other room and the seventh leaves no marker', async () => {
  const world = await peerWorld('e2e-peer-pair', ['하람', '도경', '은솔'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '창고 일곱 군데 재고를 은솔한테 물어 모으기', make: true })], [{ say: '도경이 여섯 군데를 모아 왔어요.' }]],
    도경: [[{ say: '은솔한테 차례로 물어볼게요.' }, ...Array.from({ length: 7 }, (_, n) => ask('은솔', `${n + 1}번 창고 재고 세기`))], [{ say: '여섯 군데 재고가 맞아요.' }]],
    은솔: Array.from({ length: 6 }, (_, n) => [{ say: '세어 볼게요.' }, handBack(`${n + 1}번째로 센 창고는 재고가 맞아요.`)]),
  })
  app = await world.launch()
  const { 하람: sender, 도경: asker, 은솔: receiver } = world.bots
  const mine = await say(app, sender!, '창고 일곱 군데 재고를 도경이 은솔한테 하나씩 물어 모으게 해 줘')
  await expect(mine.getByText('도경이 여섯 군데를 모아 왔어요.')).toBeVisible({ timeout: 90_000 })
  await expect.poll(async () => (await room(world.paths, receiver!)).filter(line => line.startsWith('도경>'))).toHaveLength(6)
  expect((await readLinks(world.paths)).log.filter(one => one.from === asker!.id).map(one => one.reason ?? one.outcome)).toEqual([...Array.from({ length: 6 }, () => 'delivered'), 'pair-limit'])
  await expect.poll(async () => (await jobs(world.paths, asker!))[0]!.team!.members).toHaveLength(6)
  const theirs = await roomWindow(app, asker!.id)
  await expect.poll(async () => (await visibleRows(theirs)).filter(row => !row.startsWith('봇:'))).toEqual(['기록:하람이 맡긴 일'])
  await expect(theirs.getByTestId('job-card')).toHaveCount(0)
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})

test('three parts with their own labels go to three bots, a fourth with a label already taken is refused with its owner, and each bot works from a board that lists the others and never itself', async () => {
  const parts = [{ who: '도경', covers: '통영 굴 값', brief: '통영 굴 도매 값 알아보기' }, { who: '은솔', covers: '여수 갓김치 값', brief: '여수 갓김치 한 통 값 알아보기' }, { who: '채윤', covers: '벌교 꼬막 값', brief: '벌교 꼬막 한 망 값 알아보기' }]
  const world = await peerWorld('e2e-peer-board', ['하람', '도경', '은솔', '채윤', '지후'], {
    하람: [[{ say: '셋한테 나눠 맡길게요.' }, assign(...parts, { who: '지후', covers: '통영  굴 값', brief: '통영 굴 소매 값 알아보기' })], [{ say: '세 군데 값을 모았어요.' }]],
    ...Object.fromEntries(parts.map(({ who }) => [who, [[{ say: '알아볼게요.' }, { wait: 3000 }, handBack('{{board}}')]]])),
    지후: [[{ say: '이 말은 나오면 안 돼요.' }]],
  })
  app = await world.launch()
  const sender = world.bots['하람']!
  const mine = await say(app, sender, '남해안 세 군데 특산물 값을 한 명씩 맡겨 줘')
  await expect.poll(async () => (await jobs(world.paths, sender))[0]?.team?.members.length, { timeout: 30_000 }).toBe(3)
  const assigned = async (): Promise<string[]> => (await readAudit(world.paths, new Date().toISOString().slice(0, 10))).filter(entry => entry.kind === 'result' && entry.tool === 'assign').map(entry => entry.detail ?? '')
  await expect.poll(async () => (await assigned()).length).toBe(1)
  expect(JSON.parse((await assigned())[0]!)).toMatchObject({ started: parts.map(({ who, covers }) => ({ who, part: covers })), refused: [{ who: '지후', part: '통영 굴 값', reason: 'same-part', owner: '도경' }] })
  await expect.poll(() => visibleRows(mine), { timeout: 60_000 }).toEqual(['나:남해안 세 군데 특산물 값을 한 명씩 맡겨 줘', '봇:셋한테 나눠 맡길게요.', '봇:세 군데 값을 모았어요.'])
  expect(await room(world.paths, world.bots['지후']!)).toEqual([])
  const members = (await jobs(world.paths, sender))[0]!.team!.members
  for (const [at, { who }] of parts.entries()) {
    const board = members.find(m => m.role === who)!.handBack!.items[0]!.text.split('\n')
    expect(board, who).toEqual([`Ask card: ${[...parts.map(part => part.brief), '통영 굴 소매 값 알아보기'].join(', ')}`, 'The other parts, each theirs to cover:', ...parts.filter((_, other) => other !== at).map(part => `- ${part.who}, "${part.covers}" [still working]`)])
    expect(board.join('\n')).not.toMatch(/[\\/]|\b[0-9a-f]{8}\b/)
  }
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})

test('seven named parts for one job: six parts are made and the tool result gives the seventh as refused for the open limit', async () => {
  const names = ['도경', '은솔', '채윤', '지후', '서우', '나은', '로운']
  const world = await peerWorld('e2e-peer-open', ['하람', ...names], {
    하람: [[{ say: '일곱 명한테 나눠 맡길게요.' }, assign(...names.slice(0, 4).map(who => ({ who, brief: `${who} 구역 가로등 점검` }))), assign(...names.slice(4).map(who => ({ who, brief: `${who} 구역 가로등 점검` })))], [{ say: '여섯 구역 점검이 끝났어요.' }]],
    ...Object.fromEntries(names.map(name => [name, [[{ say: '점검해 볼게요.' }, { wait: 4000 }, handBack(`${name} 구역은 이상 없어요.`)]]])),
  })
  app = await world.launch()
  const sender = world.bots['하람']!
  const mine = await say(app, sender, '일곱 구역 가로등 점검을 한 명씩 맡겨 줘')
  await expect.poll(async () => (await jobs(world.paths, sender))[0]?.team?.members.length, { timeout: 30_000 }).toBe(6)
  const assigned = async (): Promise<string[]> => (await readAudit(world.paths, new Date().toISOString().slice(0, 10))).filter(entry => entry.kind === 'result' && entry.tool === 'assign').map(entry => entry.detail ?? '')
  await expect.poll(async () => (await assigned()).length).toBe(2)
  expect(JSON.parse((await assigned())[1]!)).toMatchObject({ started: [{ who: '서우' }, { who: '나은' }], refused: [{ who: '로운', reason: 'open-limit' }] })
  expect(await room(world.paths, world.bots['로운']!)).toEqual([])
  await expect.poll(() => visibleRows(mine), { timeout: 60_000 }).toEqual(['나:일곱 구역 가로등 점검을 한 명씩 맡겨 줘', '봇:일곱 명한테 나눠 맡길게요.', '봇:여섯 구역 점검이 끝났어요.'])
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})

test('the first bot is handed work like any other: its room keeps one request line naming who sent it, with the brief and what it handed back, and its answer comes back to the asking room', async () => {
  const world = await peerWorld('e2e-peer-primary', ['하람'], {
    하람: [[{ say: 'Openus한테 맡길게요.' }, assign({ who: 'Openus', brief: '내일 아침 버스 첫차 시간 알아보기' })], [{ say: 'Openus가 알려줬어요. 첫차는 5시 10분이에요.' }]],
    Openus: [[{ say: '첫차 시간 볼게요.' }, { wait: 2000 }, handBack('첫차는 5시 10분에 떠나요.')]],
  })
  app = await world.launch()
  const primary = (await loadBots(world.paths)).find(bot => bot.primary)!
  const theirs = await roomWindow(app, primary.id)
  const mine = await say(app, world.bots['하람']!, '내일 첫차 시간 Openus한테 물어봐 줘')
  await expect.poll(async () => (await visibleRows(theirs))[0], { timeout: 30_000 }).toBe('기록:하람이 맡긴 일')
  await expect.poll(() => visibleRows(mine), { timeout: 30_000 }).toEqual(['나:내일 첫차 시간 Openus한테 물어봐 줘', '봇:Openus한테 맡길게요.', '봇:Openus가 알려줬어요. 첫차는 5시 10분이에요.'])
  await expect(mine.getByTestId('job-card')).toHaveCount(0)
  await expect(theirs.getByTestId('request-brief').locator('p')).toHaveText(['내일 아침 버스 첫차 시간 알아보기'])
  await expect.poll(() => room(world.paths, primary), { timeout: 20_000 }).toEqual(['하람>내일 아침 버스 첫차 시간 알아보기'])
  expect(await visibleRows(theirs)).toEqual(['기록:하람이 맡긴 일', '봇:첫차는 5시 10분에 떠나요.'])
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})
