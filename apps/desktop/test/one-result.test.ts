import { expect, it, vi } from 'vitest'
import { changeRooms, jobParts, jobState, listTasks, newRoom, readBotTranscript, resultKey } from 'core'
import { roomTalk } from '../src/main/room-talk.js'
import { botChannel } from '../src/shared/place.js'
import { handedBack, peerDesk, said } from './peer-desk.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { readCard } from '../../../packages/core/test/result-card.js'

fakeClockEach()

const NAMES = ['미르', '가람', '나린', '다솜', '라온']
const gates = (names: readonly string[]) => Object.fromEntries(names.map(name => { let open!: () => void; const wait = new Promise<void>(resolve => { open = resolve }); return [name, { open, wait }] }))

it('four parts, one back at the due time and three landing after it one by one: two result steps, one stored result row, and its text is the second step\'s', async () => {
  const slow = gates(['나린', '다솜', '라온'])
  const desk = await peerDesk(NAMES, async step => {
    if (step.extra?.report) return said(`모종 정리 ${desk.turns.filter(turn => turn.report).length}판이에요.`)
    if (step.extra?.peer) { await slow[step.bot]?.wait; return handedBack(`${step.bot}: 모종 값을 적어 왔어요.`, `https://seedling.example/${step.nth}${step.bot.length}`) }
    await step.use('assign', { ask: '상추, 깻잎, 고추, 가지 모종 값', parts: [{ who: '가람', brief: '상추 모종 값' }, { who: '나린', brief: '깻잎 모종 값' }, { who: '다솜', brief: '고추 모종 값' }, { who: '라온', brief: '가지 모종 값' }] })
    return said('넷한테 나눠 맡겼어요.')
  })
  const reports = () => desk.turns.filter(turn => turn.report)
  const rows = async () => { const [job] = await desk.jobs('미르'); return (await readBotTranscript(desk.paths, desk.bots['미르']!.id, Infinity)).filter(turn => turn.key === resultKey(job!.id)) }
  await desk.chat('미르', '텃밭 모종 네 가지 값을 넷이 하나씩 물어봐 줘')
  await vi.waitFor(async () => { expect(reports()).toHaveLength(1); expect(await rows()).toHaveLength(1) })
  const first = readCard(reports()[0]!.message)
  expect(first.parts.map(part => [part.who, part.state])).toEqual([['가람', 'done'], ['나린', 'working'], ['다솜', 'working'], ['라온', 'working']])
  expect((await rows())[0]!.text).toBe('모종 정리 1판이에요.')
  const placed = (await rows())[0]!
  for (const name of ['나린', '다솜']) {
    slow[name]!.open()
    await vi.waitFor(async () => expect(jobParts((await desk.jobs('미르'))[0]!).find(m => m.role === name)!.state).toBe('done'))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(reports()).toHaveLength(1)
  }
  slow['라온']!.open()
  await desk.idle()
  expect(reports()).toHaveLength(2)
  const second = readCard(reports()[1]!.message)
  expect(second.parts.map(part => [part.who, part.state, part.told])).toEqual([['가람', 'done', true], ['나린', 'done', undefined], ['다솜', 'done', undefined], ['라온', 'done', undefined]])
  expect(second.fact).toMatch(/^No part is running/)
  const stored = await rows()
  expect(stored.map(turn => turn.text)).toEqual(['모종 정리 2판이에요.'])
  expect([stored[0]!.id, stored[0]!.at]).toEqual([placed.id, placed.at])
  expect(await desk.room('미르')).toEqual(['나>텃밭 모종 네 가지 값을 넷이 하나씩 물어봐 줘', '→가람:done', '→나린:done', '→다솜:done', '→라온:done', '넷한테 나눠 맡겼어요.', '모종 정리 2판이에요.'])
  expect(jobState((await desk.jobs('미르'))[0]!)).toBe('delivered')
})

it('a group room with three members and one job gets exactly one result row, written by the job\'s owner, and a late part rewrites that row', async () => {
  const slow = gates(['라온'])
  const desk = await peerDesk(NAMES, async step => {
    if (step.extra?.report) return said(`${step.bot}: 현수막 견적 ${desk.turns.filter(turn => turn.report).length}판이에요.`)
    if (step.extra?.peer) { await slow[step.bot]?.wait; return handedBack(`${step.bot}: 현수막 견적을 받았어요.`, `https://banner.example/${step.bot.length}${step.nth}`) }
    if (step.bot !== '가람') return said(`${step.bot}: 저는 가람 쪽 결과를 기다릴게요.`)
    await step.use('assign', { ask: '현수막 견적 두 곳', parts: [{ who: '미르', brief: '시청 앞 인쇄소 현수막 견적' }, { who: '라온', brief: '역 앞 인쇄소 현수막 견적' }] })
    return said('가람: 둘한테 맡겼어요.')
  })
  const made = await changeRooms(desk.paths, (rooms, bots) => { const one = newRoom(['가람', '나린', '다솜'].map(name => desk.bots[name]!.id), bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value.id
  const { talk, heardBy } = roomTalk({ paths: desk.paths, accept: (request, kind, options) => desk.tasks.accept(request, kind, options), speaking: room => desk.tasks.floor.speaking(room), broadcast: event => { desk.events.push(event) }, busy: botId => !!desk.tasks.doing(botId), stop: async room => { await desk.tasks.stopChannel(botChannel(room)) } })
  desk.rooms.heardBy = heardBy
  const results = async () => { const job = (await listTasks(desk.paths)).find(task => task.room === group && jobParts(task).length); return (await readBotTranscript(desk.paths, group, Infinity)).filter(turn => job && turn.key === resultKey(job.id)) }
  await talk(group, '@가람 @나린 @다솜 체육대회 현수막 견적 좀 받아 줘', [], undefined)
  await vi.waitFor(async () => expect((await results()).map(turn => [turn.by?.name, turn.text])).toEqual([['가람', '가람: 현수막 견적 1판이에요.']]))
  slow['라온']!.open()
  await desk.idle()
  expect(desk.turns.filter(turn => turn.report).map(turn => turn.bot)).toEqual(['가람', '가람'])
  expect((await results()).map(turn => [turn.by?.name, turn.text])).toEqual([['가람', '가람: 현수막 견적 2판이에요.']])
  expect((await readBotTranscript(desk.paths, group, Infinity)).filter(turn => turn.text.endsWith('판이에요.'))).toHaveLength(1)
})
