import { expect, it, vi } from 'vitest'
import { HOLD_DEFER_MS, openItems, readBotTranscript, roomNote, roomTurns, roomView } from 'core'
import { roomTalk } from '../src/main/room-talk.js'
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
  const talk = roomTalk({ paths: desk.paths, accept: (request, kind, options) => desk.tasks.accept(request, kind, options), broadcast: event => { desk.events.push(event) } })
  const lines = async (name: string) => (await readBotTranscript(desk.paths, desk.bots[name]!.id)).map(turn => `${turn.role === 'user' ? '나' : turn.by?.name ?? name}>${turn.text}`)
  return { ...desk, talk: (room: string, text: string) => talk(desk.bots[room]!.id, text), lines, overlapped: () => overlap }
}

it('a bot named in another bot\'s room answers there as itself, through its own inbox, and the room\'s own bot says nothing', async () => {
  const desk = await guestDesk(async step => said(`${step.bot}가 볼게요: 화분 물 주기는 금요일이에요.`))
  expect(await desk.talk('미르', '@하랑 화분 물 주는 날 알려줘')).toBe(true)
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑'])
  expect(await desk.lines('미르')).toEqual(['나>@하랑 화분 물 주는 날 알려줘', '하랑>하랑가 볼게요: 화분 물 주기는 금요일이에요.'])
  expect(await desk.lines('하랑')).toEqual([])
  expect(await desk.talk('미르', '화분 몇 개야?')).toBe(false)
})

it('a busy guest answers after the work it is doing, once, and never runs two turns at once across rooms', async () => {
  let free = (): void => undefined
  const desk = await guestDesk(async step => {
    if (step.bot === '하랑' && step.nth === 1) { await new Promise<void>(open => { free = open }); return said('책장 정리 끝났어요.') }
    return said(`${step.bot}: 우산은 현관에 있어요.`)
  })
  void desk.chat('하랑', '책장 정리해줘')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑']))
  await desk.talk('미르', '@하랑 우산 어디 뒀지?')
  expect((await openItems(desk.paths, desk.bots['하랑']!.id)).map(item => [item.state, item.room ?? ''])).toEqual([['claimed', ''], ['queued', desk.bots['미르']!.id]])
  free()
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑', '하랑'])
  expect(desk.overlapped()).toBe(false)
  expect((await desk.lines('미르')).filter(line => line.startsWith('하랑>'))).toEqual(['하랑>하랑: 우산은 현관에 있어요.'])
  expect(await desk.lines('하랑')).toEqual(['나>책장 정리해줘', '하랑>책장 정리 끝났어요.'])
})

it('two guests answer one after another, and the second one is given the first one\'s reply', async () => {
  const opened: string[][] = []
  const desk = await guestDesk(async step => {
    opened.push((await readBotTranscript(desk.paths, desk.bots['미르']!.id)).map(turn => turn.text))
    return said(step.bot === '하랑' ? '현관 센서는 배터리가 반이에요.' : '하랑 말대로 이번 주에 갈아요.')
  })
  await desk.talk('미르', '@하랑 @소담 현관 센서 배터리 어때?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑', '소담'])
  expect(opened[1]).toContain('현관 센서는 배터리가 반이에요.')
  const room = await readBotTranscript(desk.paths, desk.bots['미르']!.id)
  const view = (await roomView(desk.paths, desk.bots['미르']!.id))!
  const seen = roomTurns(room.slice(0, -1), room[0]!.turn)
  expect(seen.history).toEqual([])
  expect(seen.said).toEqual([{ name: '하랑', text: '현관 센서는 배터리가 반이에요.' }])
  expect(roomNote(view, desk.bots['소담']!.id, seen.said)).toContain('하랑: 현관 센서는 배터리가 반이에요.')
  expect(desk.overlapped()).toBe(false)
})

it('a guest who stays busy is passed after the hold, the one after it answers, and the passed one answers later', async () => {
  let free = (): void => undefined
  const desk = await guestDesk(async step => {
    if (step.bot === '하랑' && step.nth === 1) { await new Promise<void>(open => { free = open }); return said('세금 계산 끝났어요.') }
    return said(`${step.bot}: 택배는 오후에 와요.`)
  })
  void desk.chat('하랑', '세금 계산해줘')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑']))
  await desk.talk('미르', '@하랑 @소담 택배 언제 와?')
  await vi.advanceTimersByTimeAsync(HOLD_DEFER_MS + 10)
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑', '소담']))
  free()
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑', '소담', '하랑'])
  expect((await desk.lines('미르')).slice(1)).toEqual(['소담>소담: 택배는 오후에 와요.', '하랑>하랑: 택배는 오후에 와요.'])
})

it('a stop in the host room ends the guest that speaks and drops the guests still to come', async () => {
  const desk = await guestDesk(async step => {
    if (step.bot === '하랑') await new Promise<never>(() => undefined)
    return said('이건 나오면 안 돼요.')
  })
  await desk.talk('미르', '@하랑 @소담 @이든 오늘 회의실 비었어?')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑']))
  expect(await desk.stop('미르')).toBe(true)
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['하랑'])
  expect(await openItems(desk.paths)).toEqual([])
  expect((await desk.lines('미르')).filter(line => !line.startsWith('나>'))).toEqual([])
})
