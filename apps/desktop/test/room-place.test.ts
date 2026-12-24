import { expect, it, vi } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendBotTurn, changeRooms, newRoom, openItems, readBotTranscript } from 'core'
import { roomTalk } from '../src/main/room-talk.js'
import { learningTools } from '../src/main/learning-wiring.js'
import { botChannel, place, placeOf, workChannel } from '../src/shared/place.js'
import { createBotThreads } from '../src/renderer/src/lib/botThreads.js'
import { peerDesk, said, type Script } from './peer-desk.js'
import { done, setup } from './task-runner-fixture.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

const NAMES = ['보람', '시온', '하늘']

async function roomDesk(script: Script) {
  const ran: { bot: string; channel: string; room?: string }[] = [], live = new Map<string, number>()
  let doubled = false
  const desk = await peerDesk(NAMES, async step => {
    ran.push({ bot: step.bot, channel: step.request.channel ?? '', ...(step.extra?.room ? { room: step.extra.room.id } : {}) })
    live.set(step.bot, (live.get(step.bot) ?? 0) + 1)
    if (live.get(step.bot)! > 1) doubled = true
    try { return await script(step) } finally { live.set(step.bot, live.get(step.bot)! - 1) }
  })
  const made = await changeRooms(desk.paths, (rooms, bots) => { const one = newRoom(NAMES.map(name => desk.bots[name]!.id), bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value.id
  const { talk, heardBy } = roomTalk({ paths: desk.paths, accept: (request, kind, options) => desk.tasks.accept(request, kind, options), speaking: room => desk.tasks.floor.speaking(room), broadcast: event => { desk.events.push(event) }, busy: botId => !!desk.tasks.doing(botId), stop: async room => { await desk.tasks.stopChannel(botChannel(room)) } })
  desk.rooms.heardBy = heardBy
  return { ...desk, group, ran, say: (text: string) => talk(group, text), doubled: () => doubled }
}

it('a place names its channel from the room and the bot, and reads back from any lane of it', () => {
  expect(place('bot-7', 'bot-7')).toEqual({ channel: 'bot-bot-7', lane: 'bot-7', room: 'bot-7', botId: 'bot-7' })
  expect(place('group-a1', 'bot-7')).toEqual({ channel: 'bot-group-a1@bot-7', lane: 'group-a1@bot-7', room: 'group-a1', botId: 'bot-7' })
  expect(botChannel('bot-7')).toBe('bot-bot-7')
  for (const [lane, room, botId] of [['bot-bot-7', 'bot-7', 'bot-7'], ['bot-group-a1@bot-7', 'group-a1', 'bot-7'], ['bot-group-a1@bot-7~team-m1', 'group-a1', 'bot-7'], ['bot-bot-7~look-2', 'bot-7', 'bot-7']] as const) expect(placeOf(lane)).toMatchObject({ room, botId })
  expect(placeOf('panel')).toBeUndefined()
  expect(workChannel({ botId: 'bot-7' })).toBe('bot-bot-7')
  expect(workChannel({ botId: 'bot-7', room: 'group-a1' })).toBe('bot-group-a1@bot-7')
})

it('a member that talked in its own room and then speaks in a group runs that turn on the group place, and its own room hears nothing of it', async () => {
  const desk = await roomDesk(async step => said(step.extra?.room ? `${step.bot}: 그룹에서 답해요.` : `${step.bot}: 제 방에서 답해요.`))
  const 보람 = desk.bots['보람']!.id
  await desk.chat('보람', '오늘 일정 알려줘')
  await desk.idle()
  const before = await readBotTranscript(desk.paths, 보람)
  desk.events.length = 0
  await desk.say('@보람 주말에 뭐 해?')
  await desk.idle()
  expect(desk.ran).toEqual([{ bot: '보람', channel: botChannel(보람) }, { bot: '보람', channel: place(desk.group, 보람).channel, room: desk.group }])
  const spoken = desk.events.filter(event => 'channel' in event && placeOf(event.channel ?? '')?.botId === 보람)
  expect(spoken.length).toBeGreaterThan(0)
  expect(spoken.every(event => 'channel' in event && event.channel === place(desk.group, 보람).channel)).toBe(true)
  expect(desk.events.some(event => 'channel' in event && event.channel === botChannel(보람))).toBe(false)
  expect(await readBotTranscript(desk.paths, 보람)).toEqual(before)
  expect((await readBotTranscript(desk.paths, desk.group)).filter(turn => turn.by).map(turn => turn.text)).toEqual(['보람: 그룹에서 답해요.'])
})

it('stop in the group room ends the member speaking there, and the message waiting in its own room runs next', async () => {
  let started = (): void => undefined
  const speaking = new Promise<void>(resolve => { started = resolve })
  const desk = await roomDesk(async step => {
    if (step.extra?.room) { started(); await new Promise<never>((_, reject) => step.stopped.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) }
    return said(`${step.bot}: 제 방 일 끝냈어요.`)
  })
  const 시온 = desk.bots['시온']!.id
  await desk.say('@시온 긴 조사 좀 해줘')
  await speaking
  void desk.chat('시온', '방금 그거 말고 이것부터')
  await vi.waitFor(async () => expect((await openItems(desk.paths, 시온)).filter(item => item.state === 'queued' && !item.room)).toHaveLength(1))
  expect(await desk.tasks.stopChannel(botChannel(desk.group))).toBe(true)
  await desk.idle()
  expect(desk.ran.map(one => one.channel)).toEqual([place(desk.group, 시온).channel, botChannel(시온)])
  expect((await readBotTranscript(desk.paths, 시온)).filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(['시온: 제 방 일 끝냈어요.'])
})

it('stop typed in a member\'s own room leaves that member\'s group turn running to its answer', async () => {
  let free = (): void => undefined
  const desk = await roomDesk(async step => {
    if (step.extra?.room) { await new Promise<void>(open => { free = open }); return said(`${step.bot}: 그룹 답이에요.`) }
    return said('제 방 답이에요.')
  })
  const 하늘 = desk.bots['하늘']!.id
  await desk.say('@하늘 회의록 정리해줘')
  await vi.waitFor(() => expect(desk.ran).toHaveLength(1))
  expect(await desk.tasks.stopChannel(botChannel(하늘))).toBe(false)
  free()
  await desk.idle()
  expect((await readBotTranscript(desk.paths, desk.group)).filter(turn => turn.by).map(turn => turn.text)).toEqual(['하늘: 그룹 답이에요.'])
})

it('while a member speaks in a group, only the group place is live, so the member\'s own room shows no turn running', async () => {
  let free = (): void => undefined
  const desk = await roomDesk(async step => {
    if (step.extra?.room) { await new Promise<void>(open => { free = open }); return said(`${step.bot}: 표 정리했어요.`) }
    return said('제 방 답이에요.')
  })
  const 하늘 = desk.bots['하늘']!.id
  await desk.say('@하늘 지난달 지출 표로 정리해줘')
  await vi.waitFor(() => expect(desk.ran).toHaveLength(1))
  expect(desk.tasks.activeChannels()).toEqual([place(desk.group, 하늘).channel])
  expect(desk.tasks.doing(하늘)?.room).toBe(desk.group)
  free()
  await desk.idle()
  expect(desk.tasks.activeChannels()).toEqual([])
})

it('a member busy in its own room speaks in the group after that turn, never beside it, on one slot', async () => {
  let free = (): void => undefined
  const desk = await roomDesk(async step => {
    if (!step.extra?.room) { await new Promise<void>(open => { free = open }); return said('제 방 일 끝냈어요.') }
    return said(`${step.bot}: 그룹에도 답해요.`)
  })
  const 보람 = desk.bots['보람']!.id
  void desk.chat('보람', '보고서 써줘')
  await vi.waitFor(() => expect(desk.ran).toHaveLength(1))
  await desk.say('@보람 점심 뭐 먹을까?')
  expect(desk.tasks.activeChannels()).toEqual([botChannel(보람)])
  expect(desk.tasks.doing(보람)?.room).toBeUndefined()
  free()
  await desk.idle()
  expect(desk.ran.map(one => one.channel)).toEqual([botChannel(보람), place(desk.group, 보람).channel])
  expect(desk.doubled()).toBe(false)
})

it('looking through earlier chats from a group turn reads that room only, and from a bot\'s own room every bot\'s chat as before', async () => {
  const desk = await roomDesk(async () => said(''))
  const 시온 = desk.bots['시온']!.id
  await appendBotTurn(desk.paths, 시온, { role: 'user', text: '제주 렌터카 예약 번호는 7731이야', at: new Date().toISOString() })
  await appendBotTurn(desk.paths, desk.group, { role: 'user', text: '제주 숙소는 애월로 정했어', at: new Date().toISOString() })
  const search = async (channel: string): Promise<string> => learningTools(desk.paths, channel, () => '').find(tool => tool.name === 'search_chats')!.run({ query: '제주' }, { task: '' })
  const inGroup = await search(place(desk.group, 시온).channel), own = await search(botChannel(시온))
  expect(inGroup).toContain('애월')
  expect(inGroup).not.toContain('7731')
  expect(own).toContain('7731')
})

it('a group turn cut off by a quit runs again on the group place after the restart', async () => {
  const gate: { open?: () => void } = {}
  const first = await setup(async () => { await new Promise<void>(open => { gate.open = open }); return done('끝') })
  const channel = place('group-r1', 'bot-1').channel
  void first.runner.accept({ engineId: '', botId: 'bot-1', channel, message: '그룹에서 맡은 일', history: [] }, 'user', { room: 'group-r1' })
  await vi.waitFor(() => expect(first.sent).toHaveLength(1))
  expect(first.sent[0]!.request.channel).toBe(channel)
  const again = await setup(async () => done('다시 해서 끝'), undefined, first.paths)
  await again.runner.resume()
  await vi.waitFor(() => expect(again.sent).toHaveLength(1))
  expect(again.sent[0]!.request.channel).toBe(channel)
  expect(again.sent[0]!.extra?.room?.id).toBe('group-r1')
  gate.open?.()
})

it('the window files a group turn\'s words under the room, spoken by the member, and the member\'s own thread stays as it was', () => {
  const store = createBotThreads(), at = place('group-w', 'bot-5')
  store.handleEvent({ type: 'bot:working', channel: botChannel('group-w'), working: true, guest: true })
  store.handleEvent({ type: 'bot:working', channel: at.channel, working: true })
  store.handleEvent({ type: 'chat:token', channel: at.channel, text: '' })
  store.handleEvent({ type: 'chat:token', channel: at.channel, text: '회의는 세 시예요.' })
  store.handleEvent({ type: 'bot:step', channel: at.channel, line: '일정 보는 중' })
  expect(store.thread('group-w').messages.filter(m => m.by).map(m => [m.by?.id, m.text])).toEqual([['bot-5', '회의는 세 시예요.']])
  expect(store.thread('group-w').speakers?.['bot-5']).toEqual({ lines: ['일정 보는 중'], awaiting: false })
  expect(store.thread('bot-5')).toMatchObject({ busy: false, messages: [], workLines: [] })
})

it('the room keeps the place of the member that last worked in it, so its work panel follows that member\'s pages; a bot\'s own room keeps none', () => {
  const store = createBotThreads(), first = place('porch', 'bot-a'), second = place('porch', 'bot-b')
  store.handleEvent({ type: 'bot:working', channel: botChannel('porch'), working: true, guest: true })
  store.handleEvent({ type: 'bot:step', channel: `${first.channel}~helper`, line: '지도 여는 중' })
  expect(store.thread('porch').lane).toBe(first.channel)
  store.handleEvent({ type: 'chat:token', channel: second.channel, text: '표는 여기 있어요.' })
  expect(store.thread('porch').lane).toBe(second.channel)
  store.handleEvent({ type: 'bot:working', channel: botChannel('porch'), working: false, guest: true })
  expect(store.thread('porch').lane).toBe(second.channel)
  store.handleEvent({ type: 'bot:working', channel: botChannel('bot-a'), working: true })
  store.handleEvent({ type: 'bot:step', channel: botChannel('bot-a'), line: '메일 보는 중' })
  expect(store.thread('bot-a').lane).toBeUndefined()
})

it('no file but the place module builds a bot channel from an id', async () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url))
  const files = (await readdir(src, { recursive: true })).filter(name => /\.tsx?$/.test(name)).map(name => join(src, name))
  const built: string[] = []
  for (const file of files) {
    const rel = relative(src, file).split('\\').join('/')
    if (rel === 'shared/place.ts') continue
    const text = await readFile(file, 'utf8')
    if (/`bot-\$\{/.test(text) || /'bot-'\s*\+/.test(text) || /\.slice\(\s*'bot-'\.length\s*\)/.test(text) || /replace\(\/\^bot-\//.test(text)) built.push(rel)
  }
  expect(built).toEqual([])
})
