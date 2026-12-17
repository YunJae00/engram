import { expect, it, vi } from 'vitest'
import { changeRooms, HOLD_DEFER_MS, newRoom, openItems, readBotTranscript, readRooms } from 'core'
import { roomTalk } from '../src/main/room-talk.js'
import { handedBack, peerDesk, said, type Script } from './peer-desk.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

const NAMES = ['미르', '가람', '나린', '다솜', '라온']

async function groupDesk(members: readonly string[], script: Script) {
  const live = new Map<string, number>()
  let overlap = false
  const desk = await peerDesk(NAMES, async step => {
    live.set(step.bot, (live.get(step.bot) ?? 0) + 1)
    if ([...live.values()].reduce((sum, one) => sum + one, 0) > 1 && step.extra?.room) overlap = true
    try { return await script(step) } finally { live.set(step.bot, live.get(step.bot)! - 1) }
  })
  const made = await changeRooms(desk.paths, (rooms, bots) => { const one = newRoom(members.map(name => desk.bots[name]!.id), bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value.id
  const talk = roomTalk({ paths: desk.paths, accept: (request, kind, options) => desk.tasks.accept(request, kind, options), broadcast: event => { desk.events.push(event) } })
  const lines = async () => (await readBotTranscript(desk.paths, group)).map(turn => turn.sent ? `→${turn.sent.to?.name ?? ''}` : turn.event ? `·${turn.event.kind}` : `${turn.role === 'user' ? '나' : turn.by?.name ?? '?'}>${turn.text}`)
  return { ...desk, group, say: (text: string) => talk(group, text), lines, overlapped: () => overlap }
}

it('a round of three speaks strictly one at a time, and each later speaker is started after the replies before it are in the room', async () => {
  const seen: Record<string, string[]> = {}
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    seen[step.bot] = (await readBotTranscript(desk.paths, desk.group)).filter(turn => turn.by).map(turn => turn.by!.name)
    return said(`${step.bot}: 저는 목요일이 좋아요.`)
  })
  await desk.say('@다솜 @가람 @나린 회식 무슨 요일이 좋아?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['다솜', '가람', '나린'])
  expect(seen).toEqual({ 다솜: [], 가람: ['다솜'], 나린: ['다솜', '가람'] })
  expect(desk.overlapped()).toBe(false)
  expect(desk.turns.every(turn => !turn.peer)).toBe(true)
  expect((await desk.lines()).slice(1)).toEqual(['다솜>다솜: 저는 목요일이 좋아요.', '가람>가람: 저는 목요일이 좋아요.', '나린>나린: 저는 목요일이 좋아요.'])
})

it('with no mention exactly one member answers: the first one, then whoever spoke there last, and the others get no item at all', async () => {
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => said(`${step.bot}가 답해요.`))
  await desk.say('다들 점심 먹었어?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람'])
  await desk.say('@다솜 너는 뭐 먹었어?')
  await desk.idle()
  await desk.say('내일은 뭐 먹지?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '다솜', '다솜'])
  expect((await readRooms(desk.paths))[0]!.lastActive?.[0]).toBe(desk.bots['다솜']!.id)
  for (const name of ['나린']) expect(await readBotTranscript(desk.paths, desk.bots[name]!.id)).toEqual([])
})

it('everyone named with the room handle answers in member order, and a bot named from outside joins with an event line and then answers', async () => {
  const desk = await groupDesk(['가람', '나린'], async step => said(`${step.bot} 왔어요.`))
  await desk.say('@everyone 출근했어?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '나린'])
  await desk.say('@라온 너도 와서 봐줘')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '나린', '라온'])
  expect((await readRooms(desk.paths))[0]!.members).toEqual([desk.bots['가람']!.id, desk.bots['나린']!.id, desk.bots['라온']!.id])
  expect((await desk.lines()).slice(-3)).toEqual(['·joined', '나>@라온 너도 와서 봐줘', '라온>라온 왔어요.'])
})

it('a speaker busy elsewhere is passed after the hold, the round goes on, and its reply lands in the room later', async () => {
  let free = (): void => undefined
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.bot === '가람' && !step.extra?.room) { await new Promise<void>(open => { free = open }); return said('보고서 다 썼어요.') }
    return said(`${step.bot}: 회의는 3시예요.`)
  })
  void desk.chat('가람', '보고서 써줘')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['가람']))
  await desk.say('@가람 @나린 @다솜 회의 몇 시야?')
  await vi.advanceTimersByTimeAsync(HOLD_DEFER_MS + 10)
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '나린', '다솜']))
  free()
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '나린', '다솜', '가람'])
  expect((await desk.lines()).slice(1)).toEqual(['나린>나린: 회의는 3시예요.', '다솜>다솜: 회의는 3시예요.', '가람>가람: 회의는 3시예요.'])
})

it('a stop in the group ends the speaker and drops the speakers still to come', async () => {
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.bot === '가람') await new Promise<never>(() => undefined)
    return said('나오면 안 되는 말이에요.')
  })
  await desk.say('@가람 @나린 @다솜 다음 주 일정 말해줘')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['가람']))
  expect(await desk.tasks.stopChannel(`bot-${desk.group}`)).toBe(true)
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람'])
  expect(await openItems(desk.paths)).toEqual([])
  expect((await desk.lines()).filter(line => !line.startsWith('나>'))).toEqual([])
})

it('work a member hands over from the group shows its marker in the group, only the request as a log turn in the receiver\'s own room, and the result back in the group from that member', async () => {
  const desk = await groupDesk(['가람', '나린'], async step => {
    if (step.extra?.report) return said('라온이 찾아왔어요. 꽃집은 9시에 열어요.')
    if (step.extra?.peer) return handedBack('꽃집은 9시에 열어요')
    await step.use('assign', { ask: '꽃집', parts: [{ who: '라온', brief: '동네 꽃집 여는 시간' }] })
    return said('라온한테 맡겼어요.')
  })
  await desk.say('@가람 꽃집 여는 시각은 라온이 맡아 줘')
  await desk.idle()
  expect(await desk.lines()).toEqual(['나>@가람 꽃집 여는 시각은 라온이 맡아 줘', '→라온', '가람>라온한테 맡겼어요.', '가람>라온이 찾아왔어요. 꽃집은 9시에 열어요.'])
  expect(await desk.room('라온')).toEqual(['가람>동네 꽃집 여는 시간'])
  expect(await desk.room('가람')).toEqual([])
})

it('a speaker that names other members brings them in: each answers for itself as its own card, in the order named, once per message, and nobody answers in another\'s name', async () => {
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => said(step.bot === '가람' ? '저는 일정 정리를 잘해요. @다솜 @나린 둘도 직접 말해 줘요. @가람' : step.bot === '다솜' ? '다솜: 저는 자료 찾기요. @나린 @가람' : `${step.bot}: 저는 제 일을 말할게요.`))
  await desk.say('각자 잘하는 거 하나씩 말해 줄래?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '다솜', '나린'])
  expect((await desk.lines()).slice(1)).toEqual(['가람>저는 일정 정리를 잘해요. @다솜 @나린 둘도 직접 말해 줘요. @가람', '다솜>다솜: 저는 자료 찾기요. @나린 @가람', '나린>나린: 저는 제 일을 말할게요.'])
  await desk.say('오늘 점심 뭐 먹지?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '다솜', '나린', '나린'])
})
