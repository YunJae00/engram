import { expect, it, vi } from 'vitest'
import { changeRooms, HOLD_DEFER_MS, jobFacts, jobParts, keepFriend, listTasks, openJobOf, newRoom, openItems, readBotTranscript, readRooms, replyNote, speakers } from 'core'
import { roomTalk } from '../src/main/room-talk.js'
import { roomJobs } from '../src/main/room-jobs.js'
import type { Made, MakeJob } from '../src/main/team-runner.js'
import { botChannel } from '../src/shared/place.js'
import { handedBack, peerDesk, said, type Script } from './peer-desk.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

const NAMES = ['미르', '가람', '나린', '다솜', '라온']

async function groupDesk(members: readonly string[], script: Script, make?: (job: MakeJob) => Promise<Made>) {
  const live = new Map<string, number>()
  let overlap = false
  const desk = await peerDesk(NAMES, async step => {
    live.set(step.bot, (live.get(step.bot) ?? 0) + 1)
    if ([...live.values()].reduce((sum, one) => sum + one, 0) > 1 && step.extra?.room) overlap = true
    try { return await script(step) } finally { live.set(step.bot, live.get(step.bot)! - 1) }
  }, undefined, make)
  const made = await changeRooms(desk.paths, (rooms, bots) => { const one = newRoom(members.map(name => desk.bots[name]!.id), bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value.id
  const { talk, heardBy } = roomTalk({ paths: desk.paths, accept: (request, kind, options) => desk.tasks.accept(request, kind, options), speaking: room => desk.tasks.floor.speaking(room), broadcast: event => { desk.events.push(event) }, busy: botId => !!desk.tasks.doing(botId), stop: async room => { await desk.tasks.stopChannel(botChannel(room)) } })
  desk.rooms.heardBy = heardBy
  const lines = async () => (await readBotTranscript(desk.paths, group)).map(turn => turn.sent ? `→${turn.sent.to?.name ?? ''}` : turn.event ? `·${turn.event.kind}` : `${turn.role === 'user' ? '나' : turn.by?.name ?? '?'}>${turn.text}`)
  return { ...desk, group, say: (text: string, re?: string) => talk(group, text, [], undefined, re), lines, overlapped: () => overlap }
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

it('with no mention one member is tried at a time, the most recently active first: the one that passes leaves no row, the round ends at the first stored reply, the member after it is never started, and a named member alone is never offered a pass', async () => {
  const offered: Record<string, boolean> = {}
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    offered[step.bot] = !!step.extra?.room?.unaddressed
    return step.bot === '나린' && step.extra?.room?.unaddressed ? { ...said(''), passed: true } : said(`${step.bot}: 저는 국수 먹었어요.`)
  })
  await desk.say('@나린 식당 예약 됐어?')
  await desk.idle()
  await desk.say('다들 점심 뭐 먹었는지 궁금하네')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['나린', '나린', '가람'])
  expect(offered).toEqual({ 가람: true, 나린: true })
  expect(desk.overlapped()).toBe(false)
  expect((await desk.lines()).slice(3)).toEqual(['가람>가람: 저는 국수 먹었어요.'])
  expect((await desk.jobs('나린')).map(job => job.state)).toEqual(['done', 'done'])
  expect(await openItems(desk.paths)).toEqual([])
  await desk.say('@다솜 저녁은 어디서 먹을까?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot).slice(3)).toEqual(['다솜'])
  expect(offered['다솜']).toBe(false)
  for (const name of ['가람', '나린', '다솜']) expect(await readBotTranscript(desk.paths, desk.bots[name]!.id)).toEqual([])
})

it('the member an unnamed reply names with @ is started after that reply is in the room, and answers once', async () => {
  const seen: Record<string, string[]> = {}
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    seen[step.bot] = (await readBotTranscript(desk.paths, desk.group)).filter(turn => turn.by).map(turn => turn.text)
    return said(step.bot === '가람' ? '장보기는 제가 할게요. @다솜 계산은 어때요?' : `${step.bot}: 계산은 제가 맡을게요.`)
  })
  await desk.say('이번 주말 장보기 누가 갈래')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '다솜'])
  expect(seen).toEqual({ 가람: [], 다솜: ['장보기는 제가 할게요. @다솜 계산은 어때요?'] })
  expect(desk.overlapped()).toBe(false)
})

it('a newer message from the person drops the members not yet tried for an unnamed message, and the new message is answered next', async () => {
  let pass = (): void => undefined
  const held = new Promise<void>(open => { pass = open })
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.request.message === '창고 열쇠 본 사람') { await held; return { ...said(''), passed: true } }
    return said(`${step.bot}: 프린터는 3층에 있어요.`)
  })
  await desk.say('창고 열쇠 본 사람')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['가람']))
  await desk.say('아 그것보다 프린터 어디 있더라')
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람'])
  pass()
  await desk.idle()
  expect(desk.turns.map(turn => [turn.bot, turn.message])).toEqual([['가람', '창고 열쇠 본 사람'], ['가람', '아 그것보다 프린터 어디 있더라']])
  expect(desk.overlapped()).toBe(false)
  expect((await desk.lines()).slice(1)).toEqual(['나>아 그것보다 프린터 어디 있더라', '가람>가람: 프린터는 3층에 있어요.'])
})

it('a newer message from the person does not drop the members named in the message before it', async () => {
  let go = (): void => undefined
  const held = new Promise<void>(open => { go = open })
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.bot === '가람' && step.nth === 1) await held
    return said(`${step.bot}: ${step.request.message.includes('우산') ? '우산은 현관에 있어요.' : '택배는 아직이에요.'}`)
  })
  await desk.say('@가람 @나린 택배 왔는지 봐줄래')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['가람']))
  await desk.say('남는 우산 어디 뒀더라')
  go()
  await desk.idle()
  expect(desk.turns.map(turn => [turn.bot, turn.message.includes('우산')])).toEqual([['가람', false], ['나린', false], ['나린', true]])
  expect(desk.overlapped()).toBe(false)
  expect((await desk.lines()).filter(line => line.includes('택배는'))).toEqual(['가람>가람: 택배는 아직이에요.', '나린>나린: 택배는 아직이에요.'])
  expect((await desk.lines()).filter(line => line.includes('우산은'))).toHaveLength(1)
})

it('an exact stop word in an idle group room is stored and starts no turn', async () => {
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => said(`${step.bot}: 왜요?`))
  await desk.say('그만')
  await desk.idle()
  expect(desk.turns).toEqual([])
  expect(await desk.lines()).toEqual(['나>그만'])
  expect(await openItems(desk.paths)).toEqual([])
})

it('when every member passes, the one most recently active in the room answers once, with no pass on its menu', async () => {
  const offered: string[] = []
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.extra?.room?.unaddressed) return { ...said(''), passed: true }
    offered.push(step.bot)
    return said(`${step.bot}: 제가 볼게요.`)
  })
  await desk.say('@나린 내일 날씨 좀 봐줄래?')
  await desk.idle()
  await desk.say('흠 다음 주는 어떨까')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot).slice(1, 4).sort()).toEqual(['가람', '나린', '다솜'])
  expect(desk.turns.map(turn => turn.bot).slice(4)).toEqual(['나린'])
  expect(offered).toEqual(['나린', '나린'])
  expect((await desk.lines()).slice(1)).toEqual(['나린>나린: 제가 볼게요.', '나>흠 다음 주는 어떨까', '나린>나린: 제가 볼게요.'])
})

it('when one member\'s turn fails and the rest pass, the member most recently active still answers once; after the person stops the room, nobody does', async () => {
  const offered: string[] = []
  let stopping = false, reached = (): void => undefined
  const holding = new Promise<void>(open => { reached = open })
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.bot === '다솜' && !stopping) throw new Error('engine went away')
    if (step.extra?.room?.unaddressed) {
      if (stopping) { reached(); await new Promise(() => undefined) }
      return { ...said(''), passed: true }
    }
    offered.push(step.bot)
    return said(`${step.bot}: 제가 정리할게요.`)
  })
  await desk.say('@가람 회의록 어디 있지?')
  await desk.idle()
  await desk.say('음 다음 회의는 언제였더라')
  await desk.idle()
  expect(offered).toEqual(['가람', '가람'])
  expect((await desk.lines()).slice(1)).toEqual(['가람>가람: 제가 정리할게요.', '나>음 다음 회의는 언제였더라', '다솜>engine went away', '가람>가람: 제가 정리할게요.'])
  stopping = true
  await desk.say('그냥 다들 의견 있으면 말해줘')
  await holding
  await desk.tasks.stopChannel(botChannel(desk.group))
  await desk.idle()
  expect(offered).toEqual(['가람', '가람'])
  expect((await desk.lines()).slice(-1)).toEqual(['나>그냥 다들 의견 있으면 말해줘'])
})

it('a message that names only a friend\'s bot is not offered to every member: the member most recently active asks it, with no pass on its menu, and the friend\'s bot never joins', async () => {
  const offered: Record<string, boolean> = {}
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    offered[step.bot] = !!step.extra?.room?.unaddressed
    return said(`${step.bot}: 물어볼게요.`)
  })
  await keepFriend(desk.paths, { key: 'friend-key-윤슬', bot: '소리', owner: '윤슬' }, 'active')
  await desk.say('@나린 화분 물 줬어?')
  await desk.idle()
  for (const key of Object.keys(offered)) delete offered[key]
  await desk.say('@소리 이번 달 전시 일정 알아?')
  await desk.idle()
  expect(offered).toEqual({ 나린: false })
  expect((await readRooms(desk.paths)).find(room => room.id === desk.group)!.members).toHaveLength(3)
  expect((await desk.lines()).slice(-2)).toEqual(['나>@소리 이번 달 전시 일정 알아?', '나린>나린: 물어볼게요.'])
})

it('a friend\'s bot named while a member\'s words are on screen and not stored yet is asked by that member, not by one who spoke earlier or never', async () => {
  let store = (): void => undefined
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.bot === '나린' && step.nth === 1) { await desk.tasks.floor.take(desk.group, desk.bots['나린']!.id, false); await new Promise<void>(open => { store = open }) }
    return said(`${step.bot}: 알아볼게요.`)
  })
  await keepFriend(desk.paths, { key: 'friend-key-윤슬', bot: '소리', owner: '윤슬' }, 'active')
  await desk.say('@다솜 창문 닫았어?')
  await desk.idle()
  await desk.say('@나린 택배 왔어?')
  await vi.waitFor(() => expect(desk.tasks.floor.speaking(desk.group)).toBe(desk.bots['나린']!.id))
  await desk.say('@소리 주말에 문 여는지 궁금해')
  store()
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['다솜', '나린', '나린'])
  expect((await readRooms(desk.paths)).find(room => room.id === desk.group)!.lastActive).toEqual([desk.bots['나린']!.id, desk.bots['다솜']!.id])
})

it('a member busy in its own room is not waited for when another is free: the free member is tried first and the busy one is never started for the message', async () => {
  let free = (): void => undefined
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.bot === '가람' && !step.extra?.room) { await new Promise<void>(open => { free = open }); return said('정리 끝냈어요.') }
    return said(`${step.bot}: 저는 금요일이 돼요.`)
  })
  void desk.chat('가람', '지난 회의록 정리해줘')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['가람']))
  await desk.say('이번 주 회식 언제가 괜찮아?')
  await vi.waitFor(async () => expect((await desk.lines()).slice(1)).toEqual(['나린>나린: 저는 금요일이 돼요.']))
  free()
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '나린'])
  expect((await desk.lines()).slice(1)).toEqual(['나린>나린: 저는 금요일이 돼요.'])
})

it('a stop in the group during an unnamed round ends the one member running, starts nobody after it, and nothing lands', async () => {
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => { await new Promise<never>(() => undefined); return said(`${step.bot}: 늦었어요.`) })
  await desk.say('누가 오늘 발표 자료 볼 수 있어?')
  await vi.waitFor(() => expect(desk.turns).toHaveLength(1))
  expect(await desk.tasks.stopChannel(`bot-${desk.group}`)).toBe(true)
  await desk.idle()
  expect(await openItems(desk.paths)).toEqual([])
  expect((await desk.lines()).filter(line => !line.startsWith('나>'))).toEqual([])
  expect(desk.turns).toHaveLength(1)
})

it('an unnamed round cut off by a quit goes on after the restart: the member that was running runs again, and when it passes the next member is tried', async () => {
  const desk = await groupDesk(['가람', '나린', '다솜'], async () => { await new Promise<never>(() => undefined); return said('') })
  await desk.say('주말 당직 누가 가능해?')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['가람']))
  desk.quit()
  const again = await peerDesk(NAMES, async step => step.bot === '가람' ? { ...said(''), passed: true } : said(`${step.bot}: 저도 돼요.`), desk.paths)
  again.rooms.heardBy = roomTalk({ paths: again.paths, accept: (request, kind, options) => again.tasks.accept(request, kind, options), speaking: room => again.tasks.floor.speaking(room), broadcast: () => undefined, busy: botId => !!again.tasks.doing(botId), stop: async room => { await again.tasks.stopChannel(botChannel(room)) } }).heardBy
  await again.tasks.resume()
  await again.idle()
  expect(again.turns.map(turn => turn.bot)).toEqual(['가람', '나린'])
  expect((await desk.lines()).slice(1)).toEqual(['나린>나린: 저도 돼요.'])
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
  await desk.say('@가람 각자 잘하는 거 하나씩 말해 줄래?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '다솜', '나린'])
  expect((await desk.lines()).slice(1)).toEqual(['가람>저는 일정 정리를 잘해요. @다솜 @나린 둘도 직접 말해 줘요. @가람', '다솜>다솜: 저는 자료 찾기요. @나린 @가람', '나린>나린: 저는 제 일을 말할게요.'])
  await desk.say('@나린 오늘 점심 뭐 먹지?')
  await desk.idle()
  expect(desk.turns.map(turn => turn.bot)).toEqual(['가람', '다솜', '나린', '나린'])
})

it('a reply to a member\'s message goes to that member alone, as if named, and carries what it answers; a reply to the person\'s own message names nobody, so one member is tried at a time', async () => {
  const offered: Record<string, boolean[]> = {}, replied: Record<string, (string | undefined)[]> = {}
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    (offered[step.bot] ??= []).push(!!step.extra?.room?.unaddressed);
    (replied[step.bot] ??= []).push(step.request.re)
    if (step.extra?.room?.unaddressed && step.bot !== '나린') return { ...said(''), passed: true }
    return said(`${step.bot}: 화분은 일주일에 한 번이면 돼요.`)
  })
  await desk.say('베란다 화분 물은 얼마나 자주 줘?')
  await desk.idle()
  const rows = await readBotTranscript(desk.paths, desk.group)
  const mine = rows.find(turn => turn.role === 'user')!, hers = rows.find(turn => turn.by?.name === '나린')!
  const before = desk.turns.length
  await desk.say('겨울에도 그래?', hers.id)
  await desk.idle()
  expect(desk.turns.slice(before).map(turn => turn.bot)).toEqual(['나린'])
  expect(offered['나린']).toEqual([true, false])
  expect(replied['나린']).toEqual([undefined, hers.id])
  expect((await readBotTranscript(desk.paths, desk.group)).filter(turn => turn.role === 'user').map(turn => [turn.text, turn.re])).toEqual([['베란다 화분 물은 얼마나 자주 줘?', undefined], ['겨울에도 그래?', hers.id]])
  const again = desk.turns.length
  await desk.say('아 실내 화분 얘기야', mine.id)
  await desk.idle()
  expect(desk.turns.slice(again).map(turn => turn.bot)).toEqual(['나린'])
  expect(offered['나린']!.at(-1)).toBe(true)
  expect(offered['다솜']).toBeUndefined()
})

it('who speaks for a reply is decided by code: the member replied to comes first, ahead of the ones named, and a reply to a bot that is not a member changes nothing', () => {
  const room = { members: ['a', 'b', 'c'] }
  expect(speakers(room, ['c'], false, 'b')).toEqual(['b', 'c'])
  expect(speakers(room, ['b', 'c'], false, 'b')).toEqual(['b', 'c'])
  expect(speakers(room, [], false, 'b')).toEqual(['b'])
  expect(speakers(room, [], false, 'z')).toEqual(['a', 'b', 'c'])
  expect(speakers(room, ['c'], false, 'z')).toEqual(['c'])
  expect(speakers(room, [], true, 'c')).toEqual(['a', 'b', 'c'])
})

it('the speaker is told which message the person answered, as a fact, whoever wrote it', () => {
  expect(replyNote({ role: 'assistant', text: '**토요일** 오전이 비어 있어요.\n다른 날도 볼까요?', by: { id: 'm', name: '서연 ' } }, 'me')).toBe('This message is a reply to 서연\'s message: "**토요일** 오전이 비어 있어요.\\n다른 날도 볼까요?"')
  expect(replyNote({ role: 'assistant', text: '우산 챙기세요.' }, 'me')).toBe('This message is a reply to your earlier message: "우산 챙기세요."')
  expect(replyNote({ role: 'assistant', text: '우산 챙기세요.', by: { id: 'me', name: '지우' } }, 'me')).toBe('This message is a reply to your earlier message: "우산 챙기세요."')
  expect(replyNote({ role: 'user', text: '내일 비 와?' }, 'me')).toBe('This message is a reply to their own earlier message: "내일 비 와?"')
})

it('a member making a file in a group leaves the floor: another member answers meanwhile, its card waits in its own room while the group says it waits for the person, and its one result lands in the group as that member', async () => {
  let ask = (): void => undefined, end = (): void => undefined
  const asks = new Promise<void>(open => { ask = open }), ends = new Promise<void>(open => { end = open })
  const verdicts: string[] = []
  const desk = await groupDesk(['가람', '나린'], async step => {
    if (step.bot === '나린') return said('나린: 텐트는 제가 챙길게요.')
    if (step.extra?.report) return said('가람: 캠핑 준비물 표 만들었어요.')
    await step.use('build', { what: '캠핑 준비물 표' })
    return said('가람: 준비물 표 만들게요.')
  }, async job => {
    await asks
    verdicts.push(await desk.team.askFor(job.lane, async () => 'approve')!({ words: 'Read the gear list', url: 'https://camp.example/gear' }))
    await ends
    return { answer: '준비물 표를 만들었어요.' }
  })
  const view = async () => roomJobs(await listTasks(desk.paths), desk.group)
  const working = async () => (await view()).jobs.flatMap(job => job.parts.map(part => [part.own, part.receiver?.id, part.state]))
  await desk.say('@가람 캠핑 준비물 표로 만들어 줘')
  await vi.waitFor(async () => expect(await working()).toEqual([[true, desk.bots['가람']!.id, 'running']]))
  await desk.say('@나린 텐트는 누가 챙겨?')
  await vi.waitFor(async () => expect((await desk.lines()).at(-1)).toBe('나린>나린: 텐트는 제가 챙길게요.'))
  expect(await working()).toEqual([[true, desk.bots['가람']!.id, 'running']])
  expect((await view()).waiting).toBeUndefined()
  ask()
  await vi.waitFor(async () => expect(await desk.room('가람')).toEqual(['card:캠핑 준비물 표: Read the gear list:open']))
  expect((await view()).waiting).toEqual([desk.bots['가람']!.id])
  expect(await desk.room('나린')).toEqual([])
  const card = (await listTasks(desk.paths)).find(task => task.approvals.length)!
  await desk.call('tasks:decide', card.id, card.approvals[0]!.id, 'approve')
  await vi.waitFor(() => expect(verdicts).toEqual(['approve']))
  expect((await view()).waiting).toBeUndefined()
  end()
  await vi.waitFor(async () => expect((await desk.lines()).at(-1)).toBe('가람>가람: 캠핑 준비물 표 만들었어요.'))
  await desk.idle()
  expect(await desk.lines()).toEqual(['나>@가람 캠핑 준비물 표로 만들어 줘', '가람>가람: 준비물 표 만들게요.', '나>@나린 텐트는 누가 챙겨?', '나린>나린: 텐트는 제가 챙길게요.', '가람>가람: 캠핑 준비물 표 만들었어요.'])
  expect(await desk.room('가람')).toEqual(['card:캠핑 준비물 표: Read the gear list:approved'])
})

it('the first speaker that hands work out owns the room\'s job: a later speaker\'s assign is refused with the owner\'s name and starts nothing, it is told that job and may steer it, the next message that names nobody goes to the owner, and the room has one job and one result', async () => {
  let go!: () => void
  const gate = new Promise<void>(resolve => { go = resolve })
  const facts: Record<string, unknown>[] = [], told: string[] = []
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.bot === '라온' || step.bot === '미르') { await gate; return handedBack(`${step.bot}: 송년회 장소를 찾았어요.`) }
    if (step.extra?.report) return said('가람: 장소 두 곳을 정리했어요.')
    if (step.request.message.includes('인당')) return said(`${step.bot}: 인당 삼만 원 안에서 고를게요.`)
    if (step.bot === '가람') { facts.push(await step.use('assign', { ask: '송년회 장소 후보', parts: [{ who: '라온', brief: '을지로 송년회 장소 찾아줘' }] })); return said('가람: 라온한테 맡겼어요.') }
    told.push(jobFacts(await listTasks(desk.paths), desk.group))
    facts.push(await step.use('assign', { ask: '송년회 장소 후보', parts: [{ who: '미르', brief: '성수 송년회 장소 찾아줘' }] }))
    facts.push(await step.use('steer', { ask: '송년회 장소 후보, 성수도', add: [{ who: '미르', brief: '성수 송년회 장소 찾아줘' }] }))
    return said('나린: 성수 쪽은 미르한테도 물어봤어요.')
  })
  await desk.say('@가람 @나린 송년회 장소 후보 좀 나눠서 찾아봐 줘')
  await vi.waitFor(() => expect(desk.turns.some(turn => turn.bot === '미르')).toBe(true))
  await vi.waitFor(async () => expect((await desk.lines()).at(-1)).toBe('나린>나린: 성수 쪽은 미르한테도 물어봤어요.'))
  expect(facts[1]).toEqual({ started: [], refused: [{ reason: 'room-job-open', owner: '가람' }] })
  expect(facts[2]).toEqual({ started: [{ who: '미르', part: expect.any(String) }], runs: expect.stringContaining('background') })
  expect(told[0]).toContain('라온')
  const open = await listTasks(desk.paths), inRoom = open.filter(task => task.room === desk.group && jobParts(task).length)
  expect(inRoom.map(task => [task.botId, jobParts(task).map(m => m.role)])).toEqual([[desk.bots['가람']!.id, ['라온', '미르']]])
  expect(openJobOf(open, desk.group)?.botId).toBe(desk.bots['가람']!.id)
  expect(openJobOf(open, desk.group)?.team?.ask).toBe('송년회 장소 후보\n송년회 장소 후보, 성수도')
  expect((await desk.jobs('나린')).every(job => !job.team)).toBe(true)

  await desk.say('예산은 인당 삼만 원까지야')
  await vi.waitFor(async () => expect((await desk.lines()).at(-1)).toBe('가람>가람: 인당 삼만 원 안에서 고를게요.'))
  expect(desk.turns.filter(turn => turn.message === '예산은 인당 삼만 원까지야').map(turn => turn.bot)).toEqual(['가람'])

  go()
  await desk.idle()
  expect(desk.turns.filter(turn => turn.report).map(turn => turn.bot)).toEqual(['가람'])
  expect((await desk.lines()).filter(line => line === '가람>가람: 장소 두 곳을 정리했어요.')).toHaveLength(1)
  expect((await listTasks(desk.paths)).filter(task => task.room === desk.group && jobParts(task).length)).toHaveLength(1)
})

it('a group room keeps its one job: the owner\'s own assign marked as a different ask is refused with the owner\'s name, makes no teammate and starts nothing', async () => {
  let go!: () => void
  const gate = new Promise<void>(resolve => { go = resolve })
  const facts: Record<string, unknown>[] = []
  const desk = await groupDesk(['가람', '나린'], async step => {
    if (step.bot === '라온') { await gate; return handedBack('라온: 버스 대절 값을 찾았어요.') }
    if (step.extra?.report) return said('가람: 버스 대절 값을 정리했어요.')
    if (step.nth === 1) { await step.use('assign', { ask: '야유회 버스 대절 값', parts: [{ who: '라온', brief: '야유회 버스 대절 값 찾아줘' }] }); return said('가람: 라온한테 맡겼어요.') }
    facts.push(await step.use('assign', { ask: '강당 빔프로젝터 빌리는 곳', separate: true, parts: [{ who: '미르', brief: '빔프로젝터 빌리는 곳 찾아줘' }] }))
    return said('가람: 그건 버스 일 끝나고 볼게요.')
  })
  await desk.say('@가람 야유회 버스 대절 값 좀 알아봐 줘')
  await vi.waitFor(() => expect(desk.turns.some(turn => turn.bot === '라온')).toBe(true))
  await desk.say('@가람 강당 빔프로젝터 빌릴 데도 찾아봐 줘')
  await vi.waitFor(async () => expect((await desk.lines()).at(-1)).toBe('가람>가람: 그건 버스 일 끝나고 볼게요.'))
  expect(facts).toEqual([{ started: [], refused: [{ reason: 'room-job-open', owner: '가람' }] }])
  expect(desk.turns.some(turn => turn.bot === '미르')).toBe(false)
  expect((await listTasks(desk.paths)).filter(task => task.room === desk.group && jobParts(task).length).map(task => jobParts(task).map(m => m.role))).toEqual([['라온']])
  go()
  await desk.idle()
  expect(desk.turns.filter(turn => turn.report).map(turn => turn.bot)).toEqual(['가람'])
})

it('the stop tool called by a group member stops every job of the room, another member\'s included, and leaves the person\'s message waiting in that member\'s own room to run next', async () => {
  const stopped: Record<string, unknown>[] = []
  const desk = await groupDesk(['가람', '나린'], async step => {
    if (step.bot === '라온') return new Promise<never>(() => undefined)
    if (!step.extra?.room) return said(`${step.bot}: 네, 창문 닫고 나왔어요.`)
    if (step.bot === '가람') { await step.use('assign', { ask: '송년회 선물 후보', parts: [{ who: '라온', brief: '만 원대 송년회 선물 찾아줘' }] }); return said('가람: 라온한테 맡겼어요.') }
    await desk.chat('나린', '나올 때 창문 닫았어?')
    stopped.push(await step.use('stop', {}))
    return said('나린: 멈췄어요.')
  })
  await desk.say('@가람 송년회 선물 후보 좀 찾아줘')
  await vi.waitFor(() => expect(desk.turns.some(turn => turn.bot === '라온')).toBe(true))
  await desk.say('@나린 선물 찾는 거 이제 안 해도 된다고 전해줘')
  await desk.idle()
  expect(stopped).toEqual([{ stopped: [expect.any(String)] }])
  expect((await desk.jobs('가람')).map(job => job.state)).toEqual(['stopped'])
  expect((await desk.jobs('라온')).every(job => job.state === 'stopped')).toBe(true)
  expect(openJobOf(await listTasks(desk.paths), desk.group)).toBeUndefined()
  expect((await desk.room('나린')).filter(line => !line.startsWith('→'))).toEqual(['나>나올 때 창문 닫았어?', '나린: 네, 창문 닫고 나왔어요.'])
})

it('a message for every member: a part for a member still to answer it is refused as a fact that says the member answers itself, a part for a bot outside the room starts, and a member who already answered may be handed one', async () => {
  const facts: Record<string, unknown>[] = []
  const desk = await groupDesk(['가람', '나린', '다솜'], async step => {
    if (step.extra?.peer) return handedBack([{ text: '낮 12시에 열어요', sources: ['https://example.com/open'] }])
    if (step.extra?.report) return said('가람: 낮 12시에 연대요.')
    if (step.bot === '가람') facts.push(await step.use('assign', { ask: '분식집 여는 시간', parts: [{ who: '나린', covers: '김밥집', brief: '김밥집 여는 시간' }, { who: '라온', covers: '떡볶이집', brief: '떡볶이집 여는 시간' }] }))
    if (step.bot === '다솜') facts.push(await step.use('steer', { ask: '분식집 여는 시간', add: [{ who: '가람', covers: '순대집', brief: '순대집 여는 시간' }] }))
    return said(`${step.bot}: 저는 요즘 수영 다녀요.`)
  })
  await desk.say('@모두 요즘 뭐 하고 지내는지 한마디씩 해 줘')
  await desk.idle()
  expect(facts[0]).toMatchObject({ started: [{ who: '라온' }], refused: [{ who: '나린', reason: 'answers-this-message-itself' }] })
  expect(JSON.stringify(facts[0])).not.toMatch(/[가-힣]{2,}[^"]*answers/)
  expect((facts[1]!['refused'] as { reason: string }[] | undefined ?? []).map(one => one.reason)).not.toContain('answers-this-message-itself')
  expect(desk.turns.filter(turn => !turn.peer && !turn.report).map(turn => turn.bot)).toEqual(['가람', '나린', '다솜'])
  const job = openJobOf(await listTasks(desk.paths), desk.group) ?? (await listTasks(desk.paths)).find(task => jobParts(task).length)
  expect(jobParts(job!).map(part => part.role)).not.toContain('나린')
})
