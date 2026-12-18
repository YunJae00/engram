import { expect, it, vi } from 'vitest'
import type { EngramEvent } from '../src/shared/types.js'

const fixture = vi.hoisted(() => ({
  listeners: new Set<(event: EngramEvent) => void>(),
  receive: (event: EngramEvent) => { for (const listener of fixture.listeners) listener(event) },
  botTranscript: vi.fn(),
  chatSend: vi.fn(async () => undefined),
  queueList: vi.fn(async (): Promise<string[]> => []),
}))
vi.mock('../src/renderer/src/api.js', () => ({ api: {
  onEvent: (receive: (event: EngramEvent) => void) => { fixture.listeners.add(receive); return () => { fixture.listeners.delete(receive) } },
  botTranscript: fixture.botTranscript,
  chatSend: fixture.chatSend,
  queueList: fixture.queueList,
  chatActive: async () => [],
  tasksList: async () => [],
  roomJobs: async () => ({ jobs: [] }),
} }))
vi.mock('../src/renderer/src/lib/webPane.js', () => ({ webPane: { handleEvent: () => {} } }))
import { botThreads, loadBotThread } from '../src/renderer/src/lib/botThreadsLive.js'

it('reloads the complete transcript after task release invalidates an adopted answer load', async () => {
  const turns = [{ role: 'user', text: 'Read the report' }, { role: 'assistant', text: 'Done' }]
  let oldRead!: (value: typeof turns) => void
  fixture.botTranscript.mockImplementationOnce(() => new Promise(resolve => { oldRead = resolve })).mockResolvedValue(turns)
  fixture.receive({ type: 'bot:working', channel: 'bot-reloaded', working: true })
  fixture.receive({ type: 'chat:done', channel: 'bot-reloaded', text: 'Done' })
  fixture.receive({ type: 'bot:working', channel: 'bot-reloaded', working: false })
  oldRead([])
  await vi.waitFor(() => expect(botThreads.thread('reloaded').messages.map(m => m.text)).toEqual(['Read the report', 'Done']))
  expect(botThreads.thread('reloaded').busy).toBe(false)
})

it('after an adopted answer lands, a message waiting in the inbox shows from the host\'s list at the foot and the thread sends nothing itself', async () => {
  let finishRead!: (value: { role: 'user' | 'assistant'; text: string; inbox?: string; key?: string }[]) => void
  fixture.botTranscript.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
  fixture.queueList.mockResolvedValue(['i-next'])
  botThreads.adopt('queued-reload')
  fixture.receive({ type: 'chat:done', channel: 'bot-queued-reload', text: 'Previous answer' })
  await Promise.resolve()
  finishRead([{ role: 'user', text: 'Previous question' }, { role: 'user', text: 'Next question', inbox: 'i-next', key: 'inbox:i-next' }, { role: 'assistant', text: 'Previous answer' }])
  await vi.waitFor(() => expect(botThreads.thread('queued-reload').waiting).toEqual(['i-next']))
  await vi.waitFor(() => expect(botThreads.thread('queued-reload').messages.map(m => [m.text, m.inbox])).toEqual([['Previous question', undefined], ['Previous answer', undefined], ['Next question', 'i-next']]))
  expect(fixture.chatSend).not.toHaveBeenCalled()
  fixture.queueList.mockResolvedValue([])
  fixture.receive({ type: 'inbox:changed', botId: 'queued-reload' })
  await vi.waitFor(() => expect(botThreads.thread('queued-reload').waiting).toEqual([]))
  expect(fixture.chatSend).not.toHaveBeenCalled()
})

it('keeps Stop authoritative after a late completion echo and working notification', () => {
  botThreads.begin('stopped-echo', 'Read the app')
  fixture.receive({ type: 'bot:working', channel: 'bot-stopped-echo', working: true })
  botThreads.stop('stopped-echo', 'Stopped')
  fixture.receive({ type: 'chat:done', channel: 'bot-stopped-echo', text: 'Late answer' })
  fixture.receive({ type: 'bot:working', channel: 'bot-stopped-echo', working: true })
  expect(botThreads.thread('stopped-echo').busy).toBe(false)
  expect(botThreads.thread('stopped-echo').messages.at(-1)?.text).toBe('Stopped')
  botThreads.begin('stopped-echo', 'Read again')
  expect(botThreads.thread('stopped-echo').busy).toBe(true)
})

const stoppedBeforeStored = async (id: string, ask: string, onDisk: (ask: string) => { role: 'user' | 'assistant'; text: string }[], reload: () => void) => {
  const earlier = [{ role: 'user' as const, text: '어제 회의 몇 시였지?' }, { role: 'assistant' as const, text: '오후 3시였어요.' }]
  botThreads.load(id, earlier)
  botThreads.begin(id, ask)
  fixture.receive({ type: 'bot:working', channel: `bot-${id}`, working: true })
  botThreads.stop(id, '멈췄어요.', '멈췄어요.')
  let read!: (turns: { role: 'user' | 'assistant'; text: string }[]) => void
  fixture.botTranscript.mockReset().mockImplementationOnce(() => new Promise(resolve => { read = resolve }))
  reload()
  await vi.waitFor(() => expect(fixture.botTranscript).toHaveBeenCalled())
  read([...earlier, ...onDisk(ask)])
  await new Promise(resolve => setImmediate(resolve))
  fixture.receive({ type: 'chat:done', channel: `bot-${id}`, text: '멈췄어요.', stop: `stop-${id}` })
  return botThreads.thread(id).messages.map(m => m.text)
}

it('a stopped turn keeps its stop line when the room read disk before the host stored it, with or without the ask stored', async () => {
  const kept = (ask: string) => ['어제 회의 몇 시였지?', '오후 3시였어요.', ask, '멈췄어요.']
  const asked = (ask: string) => [{ role: 'user' as const, text: ask }]
  expect(await stoppedBeforeStored('stop-inbox', '서랍 속 영수증 전부 더해 줘', asked, () => fixture.receive({ type: 'inbox:changed', botId: 'stop-inbox' }))).toEqual(kept('서랍 속 영수증 전부 더해 줘'))
  expect(await stoppedBeforeStored('stop-room', '주말 등산 코스 골라 줘', asked, () => fixture.receive({ type: 'room:changed', room: 'stop-room' }))).toEqual(kept('주말 등산 코스 골라 줘'))
  expect(await stoppedBeforeStored('stop-unasked', '분리수거 요일 알려 줘', () => [], () => fixture.receive({ type: 'inbox:changed', botId: 'stop-unasked' }))).toEqual(kept('분리수거 요일 알려 줘'))
})

it('a stopped room still shows what lands after the stop line is stored', async () => {
  botThreads.begin('stop-fresh', '택배 도착 시간 알려줘')
  fixture.receive({ type: 'bot:working', channel: 'bot-stop-fresh', working: true })
  botThreads.stop('stop-fresh', '멈췄어요.', '멈췄어요.')
  fixture.receive({ type: 'chat:done', channel: 'bot-stop-fresh', text: '멈췄어요.', stop: 'stop-fresh-line' })
  fixture.botTranscript.mockReset().mockResolvedValue([{ role: 'user', text: '택배 도착 시간 알려줘' }, { id: 'stop-fresh-line', role: 'assistant', text: '멈췄어요.' }, { role: 'assistant', text: '도윤이 찾아 왔어요. 내일 오전에 와요.' }])
  fixture.receive({ type: 'inbox:changed', botId: 'stop-fresh' })
  await vi.waitFor(() => expect(botThreads.thread('stop-fresh').messages.map(m => m.text)).toEqual(['택배 도착 시간 알려줘', '멈췄어요.', '도윤이 찾아 왔어요. 내일 오전에 와요.']))
})

it('a room stopped while another bot speaks there keeps its stop line until that bot ends, then takes the disk once it holds that line', async () => {
  const channel = 'bot-stop-guest', guest = { id: 'haram', name: '하람' }
  const earlier = [{ role: 'user' as const, text: '@하람 이사 견적 비교해 줘' }]
  botThreads.load('stop-guest', earlier)
  fixture.receive({ type: 'bot:working', channel, working: true, guest: true })
  fixture.receive({ type: 'chat:token', channel, text: '세 군데 견적을 모으고 있어요.', by: guest })
  botThreads.stop('stop-guest', '멈췄어요.', '멈췄어요.')
  fixture.botTranscript.mockReset().mockResolvedValue(earlier)
  fixture.receive({ type: 'bot:working', channel, working: false, guest: true })
  await vi.waitFor(() => expect(fixture.botTranscript).toHaveBeenCalled())
  await new Promise(resolve => setImmediate(resolve))
  expect(botThreads.thread('stop-guest').messages.map(m => m.text)).toEqual(['@하람 이사 견적 비교해 줘', '세 군데 견적을 모으고 있어요.', '멈췄어요.'])
  fixture.receive({ type: 'chat:done', channel, text: '멈췄어요.', stop: 'stop-guest-line' })
  fixture.botTranscript.mockReset().mockResolvedValue([...earlier, { id: 'stop-guest-line', role: 'assistant', text: '멈췄어요.' }])
  fixture.receive({ type: 'room:changed', room: 'stop-guest' })
  await vi.waitFor(() => expect(botThreads.thread('stop-guest').messages.map(m => [m.text, m.id])).toEqual([['@하람 이사 견적 비교해 줘', undefined], ['멈췄어요.', 'stop-guest-line']]))
})

it('a room opened while its bot finishes work still shows what was said', async () => {
  const turns = [{ role: 'user', text: 'Count the chairs' }, { role: 'assistant', text: 'Twelve' }]
  let firstRead!: (value: typeof turns) => void
  fixture.botTranscript.mockReset().mockImplementationOnce(() => new Promise(resolve => { firstRead = resolve })).mockResolvedValue(turns)
  const opened = loadBotThread('late-room')
  fixture.receive({ type: 'bot:working', channel: 'bot-late-room', working: false })
  firstRead(turns.slice(0, 1))
  await opened
  expect(botThreads.thread('late-room').messages.map(m => m.text)).toEqual(['Count the chairs', 'Twelve'])
})

it('a shown scheduled run that ends with nothing to say leaves no row, even while its bot is still working', () => {
  botThreads.load('silent-watch', [{ role: 'user', text: 'Water the plants' }, { role: 'assistant', text: 'Watered' }])
  fixture.receive({ type: 'bot:scheduled', botId: 'silent-watch', message: 'Check the mailbox for parcels' })
  fixture.receive({ type: 'bot:working', channel: 'bot-silent-watch', working: true })
  fixture.receive({ type: 'bot:quiet', botId: 'silent-watch' })
  fixture.receive({ type: 'bot:working', channel: 'bot-silent-watch', working: false })
  expect(botThreads.thread('silent-watch').messages.map(m => m.text)).toEqual(['Water the plants', 'Watered'])
  expect(botThreads.thread('silent-watch').busy).toBe(false)
})

it('a shown scheduled run that streamed a line before a step and then ends with nothing to say keeps neither line', () => {
  botThreads.load('silent-step', [{ role: 'user', text: 'Sort the receipts' }, { role: 'assistant', text: 'Sorted' }])
  fixture.receive({ type: 'bot:scheduled', botId: 'silent-step', message: 'Look for overdue invoices' })
  fixture.receive({ type: 'chat:token', channel: 'bot-silent-step', text: 'Opening the invoice folder.' })
  fixture.receive({ type: 'chat:token', channel: 'bot-silent-step', text: '', reset: true })
  fixture.receive({ type: 'chat:token', channel: 'bot-silent-step', text: 'Still' })
  fixture.receive({ type: 'bot:quiet', botId: 'silent-step' })
  expect(botThreads.thread('silent-step').messages.map(m => m.text)).toEqual(['Sort the receipts', 'Sorted'])
})

it('a turn the room already started keeps its finished line when work ends', () => {
  botThreads.begin('kept-line', 'Check the result')
  fixture.receive({ type: 'bot:working', channel: 'bot-kept-line', working: true })
  fixture.receive({ type: 'chat:done', channel: 'bot-kept-line', text: 'One final checked result.' })
  fixture.receive({ type: 'bot:working', channel: 'bot-kept-line', working: false })
  expect(botThreads.thread('kept-line').messages.map(m => m.text)).toEqual(['Check the result', 'One final checked result.'])
})

it('a room that starts work on its own reloads the hand-back when the work ends', async () => {
  const brief = { role: 'user' as const, text: '하카타', by: { id: 'lead', name: 'Openus' } }
  botThreads.load('handed', [brief])
  fixture.botTranscript.mockResolvedValue([brief, { role: 'assistant', text: '하카타 숙소' }])
  fixture.receive({ type: 'bot:working', channel: 'bot-handed', working: true })
  fixture.receive({ type: 'bot:working', channel: 'bot-handed', working: false })
  await vi.waitFor(() => expect(botThreads.thread('handed').messages.map(m => m.text)).toEqual(['하카타', '하카타 숙소']))
})

it('what the person sends during a scheduled run that ends with nothing to say stays on screen', () => {
  botThreads.load('silent-reply', [{ role: 'assistant', text: 'Morning' }])
  fixture.receive({ type: 'bot:scheduled', botId: 'silent-reply', message: 'Check the shared calendar for changes' })
  botThreads.noteUser('silent-reply', 'Also look at Friday')
  fixture.receive({ type: 'bot:quiet', botId: 'silent-reply' })
  expect(botThreads.thread('silent-reply').messages.map(m => m.text)).toEqual(['Morning', 'Also look at Friday'])
})

it('a busy room takes a changed marker in place when another part goes to the same bot', async () => {
  const mark = (parts: string[]) => ({ role: 'assistant' as const, text: '', key: 'sent:j1:b2', sent: { job: 'j1', parts, state: 'running' as const, to: { id: 'b2', name: '가람' } } })
  botThreads.load('sender', [{ role: 'user', text: '가람이 두 군데 더 맡았어요' }, mark(['m1'])])
  fixture.receive({ type: 'bot:working', channel: 'bot-sender', working: true })
  fixture.botTranscript.mockResolvedValue([{ role: 'user', text: '가람이 두 군데 더 맡았어요' }, mark(['m1', 'm2'])])
  fixture.receive({ type: 'room:changed', room: 'sender' })
  await vi.waitFor(() => expect(botThreads.thread('sender').messages.filter(m => m.sent).map(m => m.sent!.parts)).toEqual([['m1', 'm2']]))
  expect(botThreads.thread('sender').busy).toBe(true)
})

it('a busy room shows a brief handed to it while its own turn still runs', async () => {
  botThreads.begin('receiver', 'Plan the picnic')
  fixture.receive({ type: 'bot:working', channel: 'bot-receiver', working: true })
  const brief = { role: 'user' as const, text: 'Find a park with shade', key: 'brief:j9:p1', by: { id: 'lead', name: 'Hana' }, job: 'j9', part: 'p1' }
  fixture.botTranscript.mockResolvedValue([{ role: 'user', text: 'Plan the picnic' }, brief])
  fixture.receive({ type: 'room:changed', room: 'receiver' })
  await vi.waitFor(() => expect(botThreads.thread('receiver').messages.map(m => m.text)).toContain('Find a park with shade'))
  expect(botThreads.thread('receiver').messages.filter(m => m.text === 'Plan the picnic')).toHaveLength(1)
  expect(botThreads.thread('receiver').busy).toBe(true)
})

it('a job handed over while its room answers the person waits in the inbox: the answer keeps streaming and nothing is read back over it', async () => {
  fixture.botTranscript.mockReset().mockResolvedValue([])
  botThreads.load('both-at-once', [{ role: 'assistant', text: 'Hello' }])
  fixture.receive({ type: 'bot:quick', botId: 'both-at-once', message: 'Which mug is the blue one?' })
  fixture.receive({ type: 'bot:working', channel: 'bot-both-at-once', working: true })
  fixture.receive({ type: 'chat:token', channel: 'bot-both-at-once', text: 'The blue mug' })
  fixture.receive({ type: 'inbox:changed', botId: 'both-at-once' })
  expect(botThreads.thread('both-at-once').busy).toBe(true)
  fixture.receive({ type: 'chat:token', channel: 'bot-both-at-once', text: ' is on the left shelf.' })
  await Promise.resolve()
  expect(fixture.botTranscript).not.toHaveBeenCalled()
  expect(botThreads.thread('both-at-once').messages.at(-1)).toMatchObject({ role: 'assistant', text: 'The blue mug is on the left shelf.', streaming: true })
  fixture.receive({ type: 'chat:done', channel: 'bot-both-at-once', text: 'The blue mug is on the left shelf.' })
  fixture.receive({ type: 'bot:working', channel: 'bot-both-at-once', working: false })
  expect(botThreads.thread('both-at-once').busy).toBe(false)
})

it('a row stored while the room was still answering is drawn once the answer settles, even with no key to put in place', async () => {
  botThreads.begin('late-ask', 'Pick a day')
  fixture.receive({ type: 'bot:working', channel: 'bot-late-ask', working: true })
  const settled = [{ role: 'user' as const, text: 'Pick a day' }, { role: 'assistant' as const, text: 'Saturday works.' }, { role: 'assistant' as const, text: 'Which time suits you?', options: ['Morning', 'Evening'] }]
  fixture.botTranscript.mockReset().mockResolvedValue(settled)
  fixture.receive({ type: 'room:changed', room: 'late-ask' })
  await Promise.resolve()
  expect(botThreads.thread('late-ask').messages.map(m => m.text)).not.toContain('Which time suits you?')
  fixture.receive({ type: 'chat:done', channel: 'bot-late-ask', text: 'Saturday works.' })
  fixture.receive({ type: 'bot:working', channel: 'bot-late-ask', working: false })
  await vi.waitFor(() => expect(botThreads.thread('late-ask').messages.map(m => m.text)).toEqual(['Pick a day', 'Saturday works.', 'Which time suits you?']))
  expect(botThreads.thread('late-ask').busy).toBe(false)
})

it('an answer that settles while its bot keeps working is drawn once when the room reads its stored row back', async () => {
  botThreads.load('kept-once', [{ role: 'assistant', text: 'Morning' }])
  botThreads.begin('kept-once', 'Check the plants now')
  fixture.receive({ type: 'bot:working', channel: 'bot-kept-once', working: true })
  fixture.receive({ type: 'chat:done', channel: 'bot-kept-once', text: 'The fern needs water.', key: 'answer:i-7' })
  fixture.botTranscript.mockReset().mockReturnValue(new Promise(() => {})).mockResolvedValueOnce([{ role: 'assistant', text: 'Morning' }, { role: 'user', text: 'Check the plants now' }, { role: 'assistant', text: 'The fern needs water.', key: 'answer:i-7' }])
  fixture.receive({ type: 'room:changed', room: 'kept-once' })
  await vi.waitFor(() => expect(fixture.botTranscript).toHaveBeenCalled())
  await new Promise(resolve => setImmediate(resolve))
  expect(botThreads.thread('kept-once').busy).toBe(true)
  expect(botThreads.thread('kept-once').messages.map(m => m.text)).toEqual(['Morning', 'Check the plants now', 'The fern needs water.'])
})
