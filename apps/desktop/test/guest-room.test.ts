import { expect, it, vi } from 'vitest'
import { HOLD_DEFER_MS, openItems, readBotTranscript } from 'core'
import { roomTalk } from '../src/main/room-talk.js'
import { botChannel } from '../src/shared/place.js'
import { peerDesk, said, type Script } from './peer-desk.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

const NAMES = ['미르', '하랑', '소담', '이든']

async function guestDesk(script: Script) {
  const live = new Map<string, number>()
  let overlap = false
  const desk = await peerDesk(NAMES, async step => {
    live.set(step.bot, (live.get(step.bot) ?? 0) + 1)
    if (live.get(step.bot)! > 1) overlap = true
    try { return await script(step) } finally { live.set(step.bot, live.get(step.bot)! - 1) }
  })
  const { talk, heardBy } = roomTalk({ paths: desk.paths, accept: (request, kind, options) => desk.tasks.accept(request, kind, options), speaking: room => desk.tasks.floor.speaking(room), broadcast: event => { desk.events.push(event) }, busy: botId => !!desk.tasks.doing(botId), stop: async room => { await desk.tasks.stopChannel(botChannel(room)) } })
  desk.rooms.heardBy = heardBy
  const lines = async (name: string) => (await readBotTranscript(desk.paths, desk.bots[name]!.id)).map(turn => `${turn.role === 'user' ? '나' : turn.by?.name ?? name}>${turn.text}`)
  return { ...desk, talk: (room: string, text: string) => talk(desk.bots[room]!.id, text), lines, overlapped: () => overlap }
}

it('a bot named in a 1:1 room does not answer there: the room\'s own bot runs the message, and the named bot runs nothing', async () => {
  const desk = await guestDesk(async step => said(`${step.bot}: 하랑한테 화분 물 주는 날 물어볼게요.`))
  expect(await desk.talk('미르', '@하랑 화분 물 주는 날 알려줘')).toBe(false)
  expect(await desk.lines('미르')).toEqual([])
  await desk.chat('미르', '@하랑 화분 물 주는 날 알려줘')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['미르'])
  expect(await desk.lines('미르')).toEqual(['나>@하랑 화분 물 주는 날 알려줘', '미르>미르: 하랑한테 화분 물 주는 날 물어볼게요.'])
  expect(await desk.lines('하랑')).toEqual([])
  expect(await desk.talk('미르', '화분 몇 개야?')).toBe(false)
})

it('a busy bot named in a 1:1 room gets nothing queued, and the room\'s own bot answers while it is still busy', async () => {
  let free = (): void => undefined
  const desk = await guestDesk(async step => {
    if (step.bot === '하랑' && step.nth === 1) { await new Promise<void>(open => { free = open }); return said('책장 정리 끝났어요.') }
    return said(`${step.bot}: 우산은 현관에 있어요.`)
  })
  void desk.chat('하랑', '책장 정리해줘')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑']))
  expect(await desk.talk('미르', '@하랑 우산 어디 뒀지?')).toBe(false)
  void desk.chat('미르', '@하랑 우산 어디 뒀지?')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑', '미르']))
  expect((await openItems(desk.paths, desk.bots['하랑']!.id)).map(item => [item.state, item.room ?? ''])).toEqual([['claimed', '']])
  free()
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑', '미르'])
  expect(desk.overlapped()).toBe(false)
  expect(await desk.lines('미르')).toEqual(['나>@하랑 우산 어디 뒀지?', '미르>미르: 우산은 현관에 있어요.'])
  expect(await desk.lines('하랑')).toEqual(['나>책장 정리해줘', '하랑>책장 정리 끝났어요.'])
})

it('two bots named in a 1:1 room make one turn of the room\'s own bot, and neither named bot speaks there', async () => {
  const desk = await guestDesk(async step => said(step.bot === '미르' ? '하랑이랑 소담한테 나눠 물어볼게요.' : '이 말은 나오면 안 돼요.'))
  expect(await desk.talk('미르', '@하랑 @소담 현관 센서 배터리 어때?')).toBe(false)
  await desk.chat('미르', '@하랑 @소담 현관 센서 배터리 어때?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['미르'])
  expect(await desk.lines('미르')).toEqual(['나>@하랑 @소담 현관 센서 배터리 어때?', '미르>하랑이랑 소담한테 나눠 물어볼게요.'])
  expect(await desk.lines('하랑')).toEqual([])
  expect(await desk.lines('소담')).toEqual([])
  expect(desk.overlapped()).toBe(false)
})

it('a busy named bot holds nothing back in a 1:1 room: no hold passes, the room\'s own bot answers once, and the busy bot only finishes its own work', async () => {
  let free = (): void => undefined
  const desk = await guestDesk(async step => {
    if (step.bot === '하랑' && step.nth === 1) { await new Promise<void>(open => { free = open }); return said('세금 계산 끝났어요.') }
    return said(`${step.bot}: 택배는 오후에 와요.`)
  })
  void desk.chat('하랑', '세금 계산해줘')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑']))
  expect(await desk.talk('미르', '@하랑 @소담 택배 언제 와?')).toBe(false)
  void desk.chat('미르', '@하랑 @소담 택배 언제 와?')
  await vi.advanceTimersByTimeAsync(HOLD_DEFER_MS + 10)
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑', '미르']))
  free()
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑', '미르'])
  expect((await desk.lines('미르')).slice(1)).toEqual(['미르>미르: 택배는 오후에 와요.'])
})

it('a stop in a 1:1 room ends the room\'s own bot, and no named bot was ever started', async () => {
  const desk = await guestDesk(async step => {
    if (step.bot === '미르') await new Promise<never>(() => undefined)
    return said('이건 나오면 안 돼요.')
  })
  expect(await desk.talk('미르', '@하랑 @소담 @이든 오늘 회의실 비었어?')).toBe(false)
  void desk.chat('미르', '@하랑 @소담 @이든 오늘 회의실 비었어?')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['미르']))
  expect(await desk.stop('미르')).toBe(true)
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['미르'])
  expect(await openItems(desk.paths)).toEqual([])
  expect((await desk.lines('미르')).filter(line => !line.startsWith('나>'))).toEqual([])
})
