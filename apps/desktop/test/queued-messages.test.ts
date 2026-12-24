import { expect, it, vi } from 'vitest'
import { onBotTurn, openItems, readBotTranscript } from 'core'
import { peerDesk, said, type Script } from './peer-desk.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { registerAsideIpc } from '../src/main/aside-ipc.js'
import { closeFollowUps, followUp, openFollowUps, readingFollowUps, takeFollowUps } from '../src/main/midstream-followup.js'
import type { Made } from '../src/main/team-runner.js'
import { botChannel } from '../src/shared/place.js'
import { createBotThreads, toMessage } from '../src/renderer/src/lib/botThreads.js'
import { sendBotMessage } from '../src/renderer/src/lib/attachments.js'
import { threadLang, threadT, threadWords } from '../src/renderer/src/lib/threadLang.js'
import { followSettings } from '../src/renderer/src/i18n.js'
import type { EngramApi, EngramEvent } from '../src/shared/types.js'

fakeClockEach()

type Said = Awaited<ReturnType<EngramApi['chatSay']>>
const api = (say: (channel: string, text: string, files?: string[]) => Promise<Said> = async () => ({ ok: true, inbox: 'i-steer' })) => {
  const listeners = new Set<(event: EngramEvent) => void>()
  return { onEvent: (listener: (event: EngramEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, chatSend: vi.fn(async () => ({ queued: false })), chatSay: vi.fn(say) }
}

it('ignores a late voice reply after stop, even after its done echo', async () => {
  const store = createBotThreads()
  let reply!: (answer: Said) => void
  const client = api(() => new Promise<Said>(resolve => { reply = resolve }))
  await sendBotMessage(client, store, 'one', 'First')
  const pending = sendBotMessage(client, store, 'one', 'Then this')
  store.stop('one', 'Stopped')
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: '' })
  reply({ ok: true, inbox: 'i-late', waits: true })
  await pending
  expect(store.thread('one').waiting).toEqual([])
  expect(store.thread('one').messages.some(message => message.inbox)).toBe(false)
  expect(client.chatSend).toHaveBeenCalledTimes(1)
})

it('keeps a recorded late follow-up out of any resend of its own and preserves the newer draft', async () => {
  const store = createBotThreads()
  let reply!: (answer: Said) => void
  const client = api(() => new Promise<Said>(resolve => { reply = resolve }))
  await sendBotMessage(client, store, 'one', 'First')
  const pending = sendBotMessage(client, store, 'one', 'Then this')
  store.setDraft('one', 'Still typing')
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Done' })
  reply({ ok: true, inbox: 'i-late', waits: true })
  await pending
  expect(client.chatSend).toHaveBeenCalledTimes(1)
  expect(store.thread('one').draft).toBe('Still typing')
  expect(store.thread('one').waiting).toEqual(['i-late'])
})

it('shows words sent mid-reply at once above the answer still to come, with no line of the host\'s own', async () => {
  const store = createBotThreads()
  const client = api()
  await sendBotMessage(client, store, 'one', 'Find the postings')
  store.setDraft('one', 'Only Seoul please')
  await sendBotMessage(client, store, 'one', 'Only Seoul please')
  expect(store.thread('one').draft).toBe('')
  expect(client.chatSay).toHaveBeenCalledWith('bot-one', 'Only Seoul please', [])
  expect(store.thread('one').workLines).toEqual([])
  expect(store.thread('one').messages.map(m => [m.role, m.text])).toEqual([['user', 'Find the postings'], ['user', 'Only Seoul please'], ['assistant', '']])
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'Seoul postings: 3.' })
  expect(store.thread('one').messages.map(m => m.text)).toEqual(['Find the postings', 'Only Seoul please', 'Seoul postings: 3.'])
  expect(store.thread('one').waiting).toEqual([])
})

it('hands a message with files said mid-reply to the inbox with its files, and never sends it a second time itself', async () => {
  const store = createBotThreads()
  const client = api(async (_channel, _text, files) => files?.length ? { ok: true, inbox: 'i-file', waits: true } : { ok: true, inbox: 'i-steer' })
  await sendBotMessage(client, store, 'one', 'Find the postings')
  await sendBotMessage(client, store, 'one', 'Then sum up my mail')
  const file = { id: 'file-one', name: 'notes.txt', size: 5 }
  store.setAttachments('one', [file])
  await sendBotMessage(client, store, 'one', 'Look at this too', [file])
  expect(client.chatSay).toHaveBeenLastCalledWith('bot-one', 'Look at this too', ['file-one'])
  expect(store.thread('one').attachments).toEqual([])
  expect(store.thread('one').waiting).toEqual(['i-file'])
  expect(store.thread('one').messages.at(-1)).toMatchObject({ role: 'user', text: 'Look at this too', attachments: ['file-one'], inbox: 'i-file' })
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Postings found' })
  await Promise.resolve()
  expect(client.chatSend).toHaveBeenCalledTimes(1)
})

it('stops where it is when told to, and what was set to follow stops with it', async () => {
  const store = createBotThreads()
  const chatAbort = vi.fn(async () => undefined)
  const client = { ...api(async (_channel, text) => text.startsWith('Stop') ? { ok: true, reply: 'Stopping.', action: 'stop' as const } : { ok: true, inbox: `i-${text.length}`, waits: true }), chatAbort }
  await sendBotMessage(client, store, 'one', 'First')
  await sendBotMessage(client, store, 'one', 'Then this')
  expect(store.thread('one').waiting).toEqual(['i-9'])
  await sendBotMessage(client, store, 'one', 'Stop that')
  expect(chatAbort).toHaveBeenCalledWith('bot-one')
  expect(store.thread('one').busy).toBe(false)
  expect(store.thread('one').messages.at(-1)?.text).toBe('Stopping.')
  expect(store.thread('one').waiting).toEqual([])
})

it('shows words that have to wait at once at the foot of the thread, marked as waiting, with no line of the host\'s own', async () => {
  const store = createBotThreads()
  const client = api(async () => ({ ok: true, inbox: 'i-wait', waits: true }))
  await sendBotMessage(client, store, 'two', 'Find the postings')
  store.handleEvent({ type: 'chat:token', channel: 'bot-two', text: 'Looking' })
  await sendBotMessage(client, store, 'two', 'Nothing running to take this')
  expect(store.thread('two').workLines).toEqual([])
  expect(store.thread('two').messages.map(m => [m.text, m.inbox, m.aside])).toEqual([['Find the postings', undefined, undefined], ['Looking', undefined, undefined], ['Nothing running to take this', 'i-wait', undefined]])
  expect(store.thread('two').waiting).toEqual(['i-wait'])
  store.setDraft('two', 'still typing')
  expect(store.thread('two').waiting).toEqual(['i-wait'])
  expect(store.thread('two').draft).toBe('still typing')
  expect(client.chatSend).toHaveBeenCalledTimes(1)
})

it('sends a message at once while the previous request still settles, and the host decides its turn', async () => {
  const store = createBotThreads()
  const client = api()
  let release: () => void = () => undefined
  client.chatSend.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ queued: false }) }))
  const first = sendBotMessage(client, store, 'one', 'First')
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Done' })
  store.setDraft('one', 'Second')
  await sendBotMessage(client, store, 'one', 'Second')
  expect(store.thread('one').draft).toBe('')
  expect(store.thread('one').messages.filter(m => m.role === 'user').map(m => m.text)).toEqual(['First', 'Second'])
  expect(client.chatSend.mock.calls[1]?.[0]).toMatchObject({ message: 'Second' })
  release(); await first
  expect(client.chatSend).toHaveBeenCalledTimes(2)
  expect(store.thread('one').messages.filter(m => m.role === 'user').map(m => m.text)).toEqual(['First', 'Second'])
})

it('reads the words around a conversation in the language the person writes in, and in the interface language until they have written', async () => {
  expect(threadLang([{ role: 'user', text: 'Find my mail' }, { role: 'user', text: '메일 찾아줘' }])).toBe('ko')
  expect(threadLang([{ role: 'user', text: '메일 찾아줘' }, { role: 'user', text: 'Now in English' }])).toBe('en')
  for (const uiLanguage of ['ko', 'en'] as const) {
    await followSettings({ onEvent: () => () => undefined, settingsGet: async () => ({ uiLanguage }) } as never)
    for (const quiet of [[], [{ role: 'assistant', text: 'Good morning' }], [{ role: 'assistant', text: '좋은 아침이에요' }], [{ role: 'user', text: '2 + 2 = ?' }]]) expect(threadLang(quiet)).toBe(uiLanguage)
    expect(threadWords(threadLang([])).workPreview.show).toBe(uiLanguage === 'ko' ? '화면 보기' : 'Show screen')
    expect(threadLang([{ role: 'user', text: 'tide tables please' }])).toBe('en')
    expect(threadLang([{ role: 'user', text: '물때표 보여줘' }])).toBe('ko')
  }
  expect(threadT('ko')('bots.stepSearchWeb', { arg: '공가' })).toBe('“공가” 검색하는 중')
  expect(threadT('en')('bots.thinking')).toBe('Thinking')
  expect(threadT('ko')('inbox.queuedUser')).toBe('앞 일 끝나는 대로 읽을게요')
  expect(threadT('ko')('inbox.unresolved')).toBe('이 메시지는 아직 못 읽었어요. 다시 보내 주세요.')
  expect(threadT('en')('inbox.queuedUser')).toBe('I\'ll read this as soon as the current job is done')
})

it('empties the box after words sent mid-reply even when the box held spaces around them', async () => {
  const store = createBotThreads()
  const client = api()
  await sendBotMessage(client, store, 'one', 'Find the report')
  store.setDraft('one', 'All of this month \n')
  await sendBotMessage(client, store, 'one', 'All of this month')
  expect(store.thread('one').draft).toBe('')
})

it('takes what waits from the host\'s list alone: a message keeps its mark while listed and loses it when its turn starts', async () => {
  const store = createBotThreads()
  const client = api(async () => ({ ok: true, inbox: 'i-file', waits: true }))
  await sendBotMessage(client, store, 'one', 'First')
  await sendBotMessage(client, store, 'one', 'Then the attached file', [{ id: 'file', name: 'report.txt', size: 1 }])
  expect(store.thread('one').waiting).toEqual(['i-file'])
  store.setWaiting('one', ['i-file', 'i-other'])
  expect(store.thread('one').waiting).toEqual(['i-file', 'i-other'])
  const before = store.getSnapshot()
  store.setWaiting('one', ['i-file', 'i-other'])
  expect(store.getSnapshot()).toBe(before)
  store.setWaiting('one', [])
  expect(store.thread('one').waiting).toEqual([])
  expect(store.thread('one').messages.at(-1)).toMatchObject({ inbox: 'i-file' })
})

it('leaves words said after a finished short answer to the host as their own turn, and still relays words said while it streams', async () => {
  const store = createBotThreads()
  let wrappingUp = false
  const client = api(async (_channel, text) => wrappingUp ? { ok: true, inbox: `i-${text.length}`, waits: true } : { ok: true, inbox: 'i-steer' })
  await sendBotMessage(client, store, 'one', 'Fix the date to Dec 5')
  store.handleEvent({ type: 'bot:working', channel: 'bot-one', working: true })
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'I will fix the date' })
  await sendBotMessage(client, store, 'one', 'Make it Dec 6')
  expect(client.chatSay).toHaveBeenLastCalledWith('bot-one', 'Make it Dec 6', [])
  expect(store.thread('one').waiting).toEqual([])
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: ' and remember it.\n\n' })
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: '', reset: true })
  expect(store.thread('one').busy).toBe(true)
  wrappingUp = true
  await sendBotMessage(client, store, 'one', 'What is the date now?')
  expect(store.thread('one').waiting).toEqual(['i-21'])
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Fixed to Dec 6.' })
  store.handleEvent({ type: 'bot:working', channel: 'bot-one', working: false })
  expect(client.chatSend).toHaveBeenCalledTimes(1)
  expect(store.thread('one').messages.at(-1)).toMatchObject({ role: 'user', text: 'What is the date now?', inbox: 'i-21' })
  store.setWaiting('one', [])
  store.handleEvent({ type: 'bot:working', channel: 'bot-one', working: true })
  expect(store.thread('one').messages.slice(-2).map(m => [m.role, m.text, !!m.streaming])).toEqual([['user', 'What is the date now?', false], ['assistant', '', true]])
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'It is Dec 6.' })
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'It is Dec 6.' })
  expect(store.thread('one').messages.at(-1)).toMatchObject({ role: 'assistant', text: 'It is Dec 6.' })
  expect(client.chatSend).toHaveBeenCalledTimes(1)
  expect(client.chatSay).toHaveBeenCalledTimes(2)
})

it('words typed mid-reply that the quick path does not take, refused or never answered, go to the bot by the normal send once, and come back to the box when that send fails too', async () => {
  for (const say of [async (): Promise<Said> => ({ ok: false }), async (): Promise<Said> => { throw new Error('gone') }]) {
    const store = createBotThreads()
    const client = api(say)
    await sendBotMessage(client, store, 'one', 'Find the postings')
    await sendBotMessage(client, store, 'one', 'and the Busan ones too')
    expect(client.chatSend.mock.calls.map(([request]) => (request as { message: string }).message)).toEqual(['Find the postings', 'and the Busan ones too'])
    expect(store.thread('one').messages.filter(m => m.role === 'user').map(m => m.text)).toEqual(['Find the postings', 'and the Busan ones too'])
    expect(store.thread('one').draft).toBe('')
  }
  const store = createBotThreads()
  const client = api(async () => ({ ok: false }))
  await sendBotMessage(client, store, 'one', 'Find the postings')
  client.chatSend.mockRejectedValueOnce(new Error('too long'))
  await sendBotMessage(client, store, 'one', 'a very long note')
  expect(store.thread('one').draft).toBe('a very long note')
})

it('a typed stop in a room whose own bot was idle holds reloads only until the stop call returns', async () => {
  const store = createBotThreads()
  const disk = [{ role: 'user' as const, text: '@다온 장보기 목록 짜 줘' }, { role: 'user' as const, text: '그만' }, { role: 'assistant' as const, text: '멈췄어요.' }, { role: 'assistant' as const, text: '다온이 하던 데까지 적어 뒀어요.' }]
  let abort!: () => void
  const chatAbort = vi.fn(() => new Promise<void>(resolve => { abort = resolve }))
  const client = { ...api(async () => ({ ok: true, action: 'stop' as const, reply: '멈췄어요.' })), chatAbort }
  store.load('group-b', disk.slice(0, 1))
  store.handleEvent({ type: 'bot:working', channel: 'bot-group-b', working: true, guest: true })
  const sent = sendBotMessage(client, store, 'group-b', '그만')
  await vi.waitFor(() => expect(chatAbort).toHaveBeenCalled())
  store.load('group-b', disk.slice(0, 1))
  expect(store.thread('group-b').messages.map(m => m.text)).toEqual(['@다온 장보기 목록 짜 줘', '그만', '멈췄어요.'])
  abort()
  await sent
  store.load('group-b', disk)
  expect(store.thread('group-b').messages.map(m => m.text)).toEqual(disk.map(turn => turn.text))
})

it('a stop the app confirms shows its line even when the bot that spoke in the room had already ended before the answer came back', async () => {
  const store = createBotThreads()
  const client = api(async () => { store.handleEvent({ type: 'bot:working', channel: 'bot-group-a', working: false, guest: true }); return { ok: true, action: 'stop', reply: '멈췄어요.' } })
  store.handleEvent({ type: 'bot:working', channel: 'bot-group-a', working: true, guest: true })
  store.handleEvent({ type: 'chat:token', channel: 'bot-group-a', text: '일정 볼게요.', by: { id: 'b1', name: '가온' } })
  await sendBotMessage(client, store, 'group-a', '멈춰')
  expect(store.thread('group-a').messages.filter(m => m.text === '멈췄어요.')).toHaveLength(1)
  expect(store.thread('group-a').busy).toBe(false)
})

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms) })
async function makingDesk(answerTo: Script) {
  let finish: (made: Made) => void = () => undefined
  let making = 0
  const desk = await peerDesk(['누리'], async step => {
    if (step.extra?.report) return said('이사 준비 목록 파일로 만들었어요.')
    if (step.nth > 1) return answerTo(step)
    await step.use('build', { what: '이사 준비 목록' })
    return said('이사 준비 목록 만들게요.')
  }, undefined, () => { making++; return new Promise<Made>(done => { finish = done }) })
  const id = desk.bots['누리']!.id, channel = botChannel(id), store = createBotThreads()
  registerAsideIpc({ paths: desk.paths, busy: at => desk.tasks.activeChannels().includes(at), reading: readingFollowUps, running: at => desk.tasks.running(at), accept: (request, aside) => desk.tasks.accept(request, 'user', { aside }), read: (bot, item) => desk.tasks.read(bot, item), followUp })
  const client = {
    onEvent: () => () => undefined,
    chatSend: vi.fn((request: Parameters<EngramApi['chatSend']>[0]) => desk.tasks.chat(request)),
    chatSay: vi.fn((at: string, text: string, files?: string[]) => desk.call('chat:say', at, text, files) as Promise<Said>),
  }
  await desk.chat('누리', '이사 준비 목록 파일로 만들어 줘')
  await vi.waitFor(() => expect(making).toBe(1))
  await vi.waitFor(() => expect(desk.tasks.activeChannels()).toEqual([]))
  const enter = (): Promise<void> => sendBotMessage(client, store, id, store.thread(id).draft, store.thread(id).attachments)
  return { desk, id, channel, store, client, enter, finish: () => finish({ answer: '목록을 만들었어요.' }) }
}

it('five messages in two seconds while the bot\'s own work runs, one of them sent with a double Enter, keep five rows in order, and each is read exactly once: by the step at work or by a turn of its own', async () => {
  const WORDS = ['짐은 몇 상자쯤 나올까?', '냉장고도 넣어 줘', '사다리차 불러야 해?', '관리실에 말해야 하나?', '비 오면 어떡하지?']
  const read: string[] = []
  const { desk, id, channel, store, client, enter, finish } = await makingDesk(async step => {
    openFollowUps(channel)
    read.push(step.request.message)
    await wait(700)
    const merged = takeFollowUps(channel)
    read.push(...merged)
    await wait(200)
    closeFollowUps(channel)
    return said(`${[step.request.message, ...merged].join(' ')} 답이에요.`)
  })
  const sending: Promise<void>[] = []
  for (const [at, text] of WORDS.entries()) {
    store.setDraft(id, text)
    sending.push(enter())
    if (at === 2) sending.push(enter())
    await wait(400)
  }
  await Promise.all(sending)
  await vi.waitFor(async () => { expect(desk.tasks.activeChannels()).toEqual([]); expect((await openItems(desk.paths)).filter(item => item.kind === 'user')).toEqual([]) })
  const users = async () => (await readBotTranscript(desk.paths, id)).filter(turn => turn.role === 'user').map(turn => turn.text)
  expect((await users()).slice(1)).toEqual(WORDS)
  expect(read).toEqual(WORDS)
  expect(client.chatSend.mock.calls.length + client.chatSay.mock.calls.length).toBe(WORDS.length)
  expect(store.thread(id).messages.filter(message => message.role === 'user').map(message => message.text)).toEqual(WORDS)
  expect((await desk.jobs('누리'))[0]!.team!.members.map(member => member.state)).toEqual(['working'])
  finish()
  await desk.idle()
  expect((await users()).slice(1)).toEqual(WORDS)
  expect((await desk.room('누리')).filter(line => line === '이사 준비 목록 파일로 만들었어요.')).toHaveLength(1)
})

it.each([1, 2, 3])('words typed before the turn at work can read, %i of them, are never passed by a later message: the turn reads them first, and they stay in the order they were typed in the store and on the screen, live and reloaded', async early => {
  const WORDS = ['우산 몇 개 챙길까?', '돗자리도 적어 줘', '얼음은 어디서 사?', '의자는 빌릴까?', '몇 시에 모여?']
  const read: string[] = []
  const { desk, id, channel, store, enter, finish } = await makingDesk(async step => {
    read.push(step.request.message)
    if (step.request.message === WORDS[0]) await wait(1000)
    openFollowUps(channel)
    await wait(1000)
    const merged = takeFollowUps(channel)
    read.push(...merged)
    closeFollowUps(channel)
    return said(`${[step.request.message, ...merged].join(' ')} 답이에요.`)
  })
  const rows = async () => (await readBotTranscript(desk.paths, id)).filter(turn => turn.role === 'user').map(turn => turn.text).slice(1)
  const seen = () => store.thread(id).messages.filter(message => message.role === 'user').map(message => message.text)
  store.load(id, await readBotTranscript(desk.paths, id))
  const ASKED = seen()
  expect(ASKED).toEqual(['이사 준비 목록 파일로 만들어 줘'])
  onBotTurn(room => { if (room === id) void readBotTranscript(desk.paths, id).then(turns => { for (const turn of turns) if (turn.key) store.put(id, toMessage(turn)) }) })
  const sending: Promise<void>[] = []
  for (const [at, text] of WORDS.entries()) {
    if (at === early + 1) await wait(1300)
    store.setDraft(id, text)
    sending.push(enter())
    await wait(20)
  }
  await Promise.all(sending)
  await vi.waitFor(async () => { expect(desk.tasks.activeChannels()).toEqual([]); expect((await openItems(desk.paths)).filter(item => item.kind === 'user')).toEqual([]) })
  expect(read).toEqual(WORDS)
  expect(await rows()).toEqual(WORDS)
  await vi.waitFor(() => expect(seen()).toEqual([...ASKED, ...WORDS]))
  store.load(id, await readBotTranscript(desk.paths, id))
  expect(seen()).toEqual([...ASKED, ...WORDS])
  finish()
  await desk.idle()
})

it('a message the bot takes at once is in the store before the next one can be taken, so a message typed right after it is never stored above it', async () => {
  const WORDS = ['수건은 몇 장 챙길까?', '튜브도 적어 줘', '선크림은?']
  const { desk, id, channel, finish } = await makingDesk(async step => {
    await wait(300)
    openFollowUps(channel)
    await wait(600)
    const merged = takeFollowUps(channel)
    closeFollowUps(channel)
    return said(`${[step.request.message, ...merged].join(' ')} 답이에요.`)
  })
  const order: string[] = []
  onBotTurn((room, turn) => { if (room === id && turn?.role === 'user') order.push(`stored ${turn.text}`) })
  const take = async (text: string): Promise<void> => { await desk.tasks.accept({ engineId: '', botId: id, channel, message: text, history: [] }, 'user'); order.push(`taken ${text}`) }
  await Promise.all(WORDS.map(take))
  expect(order).toEqual(WORDS.flatMap(text => [`stored ${text}`, `taken ${text}`]))
  await vi.waitFor(async () => { expect(desk.tasks.activeChannels()).toEqual([]); expect((await openItems(desk.paths)).filter(item => item.kind === 'user')).toEqual([]) })
  const rows = (await readBotTranscript(desk.paths, id)).filter(turn => turn.role === 'user')
  expect(rows.map(turn => turn.text).slice(1)).toEqual(WORDS)
  expect(rows.map(turn => turn.inbox)).toEqual(rows.map(() => undefined))
  finish()
  await desk.idle()
})

it('two messages that both had to wait keep their order when the first one gets its turn and a third message hands the second to that turn', async () => {
  const WORDS = ['먼저 날씨부터 봐 줘', '텐트는 몇 인용이야?', '랜턴도 적어 줘', '장작은 어디서 사?']
  const read: string[] = []
  const { desk, id, channel, store, enter, finish } = await makingDesk(async step => {
    read.push(step.request.message)
    if (step.request.message === WORDS[0]) { await wait(1000); return said('날씨 봤어요.') }
    openFollowUps(channel)
    await wait(1000)
    const merged = takeFollowUps(channel)
    read.push(...merged)
    closeFollowUps(channel)
    return said(`${[step.request.message, ...merged].join(' ')} 답이에요.`)
  })
  const rows = async () => (await readBotTranscript(desk.paths, id)).filter(turn => turn.role === 'user').map(turn => turn.text).slice(1)
  const sending: Promise<void>[] = []
  for (const [at, text] of WORDS.entries()) {
    if (at === 3) await wait(1300)
    store.setDraft(id, text)
    sending.push(enter())
    await wait(20)
  }
  await Promise.all(sending)
  await vi.waitFor(async () => { expect(desk.tasks.activeChannels()).toEqual([]); expect((await openItems(desk.paths)).filter(item => item.kind === 'user')).toEqual([]) })
  expect(read).toEqual(WORDS)
  expect(await rows()).toEqual(WORDS)
  store.load(id, await readBotTranscript(desk.paths, id))
  expect(store.thread(id).messages.filter(message => message.role === 'user').map(message => message.text).slice(1)).toEqual(WORDS)
  finish()
  await desk.idle()
})

it('words that turn out to wait stay above what was typed after them, and words the turn at work takes up later go back to where they were typed', () => {
  const texts = (store: ReturnType<typeof createBotThreads>) => store.thread('one').messages.map(message => message.text)
  const late = createBotThreads()
  late.begin('one', 'pack the tent')
  for (const text of ['and the stove', 'and the lamp']) late.noteUser('one', text, [], true)
  late.noteUser('one', 'see the photo', ['photo'])
  late.seatUser('one', 'and the stove', 'i-a-1', true)
  late.seatUser('one', 'and the lamp', 'i-a-2', true)
  expect(texts(late)).toEqual(['pack the tent', '', 'and the stove', 'and the lamp', 'see the photo'])
  for (const shown of ['', 'Packing now.']) {
    const store = createBotThreads()
    store.begin('one', 'pack the tent')
    if (shown) store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: shown })
    for (const text of ['and the stove', 'and the lamp', 'how many pegs?']) store.noteUser('one', text, [], true)
    store.seatUser('one', 'and the stove', 'i-a-1', true)
    store.seatUser('one', 'and the lamp', 'i-a-2', true)
    for (const [text, inbox] of [['and the lamp', 'i-a-2'], ['and the stove', 'i-a-1']] as const) store.put('one', { role: 'user', text, inbox, key: `inbox:${inbox}`, aside: true })
    expect(texts(store)).toEqual(['pack the tent', ...shown ? [shown] : [], 'and the stove', 'and the lamp', 'how many pegs?', ...shown ? [] : ['']])
  }
})

it('a message with a file sent while the bot\'s own work runs is taken at once with its file, since that work does not hold the bot, and the work goes on', async () => {
  const taken: { message: string; files: readonly string[] | undefined; making: string[] }[] = []
  const { desk, id, store, client, enter, finish } = await makingDesk(async step => {
    taken.push({ message: step.request.message, files: step.request.attachments, making: (await desk.jobs('누리'))[0]!.team!.members.map(member => member.state) })
    return said('도면 봤어요, 거실이 제일 넓어요.')
  })
  store.setDraft(id, '이 도면에서 어느 방이 제일 넓어?')
  store.setAttachments(id, [{ id: 'file-plan', name: 'plan.txt', size: 5 }])
  await enter()
  expect(taken).toEqual([{ message: '이 도면에서 어느 방이 제일 넓어?', files: ['file-plan'], making: ['working'] }])
  expect(client.chatSay).not.toHaveBeenCalled()
  expect(store.thread(id).waiting).toEqual([])
  expect((await desk.room('누리')).at(-1)).toBe('도면 봤어요, 거실이 제일 넓어요.')
  const reply = await desk.call('chat:say', botChannel(id), '이 사진도 봐 줘', ['file-photo']) as Said
  expect(reply).toMatchObject({ ok: true })
  expect(reply.waits).toBeUndefined()
  await vi.waitFor(() => expect(taken.at(-1)).toEqual({ message: '이 사진도 봐 줘', files: ['file-photo'], making: ['working'] }))
  finish()
  await desk.idle()
  expect((await desk.room('누리')).filter(line => line === '이사 준비 목록 파일로 만들었어요.')).toHaveLength(1)
})
