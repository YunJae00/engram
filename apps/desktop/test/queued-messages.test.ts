import { expect, it, vi } from 'vitest'
import { createBotThreads } from '../src/renderer/src/lib/botThreads.js'
import { flushQueuedBotMessages, sendBotMessage } from '../src/renderer/src/lib/attachments.js'
import { threadLang, threadT, threadWords } from '../src/renderer/src/lib/threadLang.js'
import { followSettings } from '../src/renderer/src/i18n.js'
import type { EngramEvent } from '../src/shared/types.js'

const api = () => {
  const listeners = new Set<(event: EngramEvent) => void>()
  return { onEvent: (listener: (event: EngramEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, chatSend: vi.fn(async () => undefined) }
}

it('ignores a late voice reply after stop, even after its done echo', async () => {
  const store = createBotThreads()
  let reply!: (answer: { ok: true }) => void
  const client = { ...api(), chatSay: () => new Promise<{ ok: true }>(resolve => { reply = resolve }) }
  await sendBotMessage(client, store, 'one', 'First')
  const pending = sendBotMessage(client, store, 'one', 'Then this')
  store.stop('one', 'Stopped')
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: '' })
  reply({ ok: true })
  await pending
  expect(store.thread('one').queued).toEqual([])
  expect(client.chatSend).toHaveBeenCalledTimes(1)
})

it('keeps a recorded late follow-up out of automatic resend and preserves the newer draft', async () => {
  const store = createBotThreads()
  let reply!: (answer: { ok: true }) => void
  const client = { ...api(), chatSay: () => new Promise<{ ok: true }>(resolve => { reply = resolve }) }
  await sendBotMessage(client, store, 'one', 'First')
  const pending = sendBotMessage(client, store, 'one', 'Then this')
  store.setDraft('one', 'Still typing')
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Done' })
  reply({ ok: true })
  await pending
  expect(client.chatSend).toHaveBeenCalledTimes(1)
  expect(store.thread('one').draft).toBe('Still typing')
})

it('shows words sent mid-reply at once above the answer still to come, with no line of the host\'s own', async () => {
  const store = createBotThreads()
  const chatSay = vi.fn(async () => ({ ok: true }))
  const client = { ...api(), chatSay }
  await sendBotMessage(client, store, 'one', 'Find the postings')
  store.setDraft('one', 'Only Seoul please')
  await sendBotMessage(client, store, 'one', 'Only Seoul please')
  expect(store.thread('one').draft).toBe('')
  expect(chatSay).toHaveBeenCalledWith('bot-one', 'Only Seoul please')
  expect(store.thread('one').workLines).toEqual([])
  expect(store.thread('one').messages.map(m => [m.role, m.text])).toEqual([['user', 'Find the postings'], ['user', 'Only Seoul please'], ['assistant', '']])
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'Seoul postings: 3.' })
  expect(store.thread('one').messages.map(m => m.text)).toEqual(['Find the postings', 'Only Seoul please', 'Seoul postings: 3.'])
  expect(store.thread('one').queued).toEqual([])
})

it('queues actual attachments but does not resend recorded aside instructions', async () => {
  const store = createBotThreads()
  const client = { ...api(), chatSay: vi.fn(async () => ({ ok: true })) }
  await sendBotMessage(client, store, 'one', 'Find the postings')
  await sendBotMessage(client, store, 'one', 'Then sum up my mail')
  const file = { id: 'file-one', name: 'notes.txt', size: 5 }
  await sendBotMessage(client, store, 'one', 'Look at this too', [file])
  expect(store.thread('one').queued.map(one => one.draft)).toEqual(['Look at this too'])
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Postings found' })
  await flushQueuedBotMessages(client, store, 'one')
  expect(client.chatSend.mock.calls[1]?.[0]).toMatchObject({ message: 'Look at this too\n\nAttached: notes.txt', attachments: ['file-one'] })
})

it('stops where it is when told to, and what was set to follow stops with it', async () => {
  const store = createBotThreads()
  const chatAbort = vi.fn(async () => undefined)
  const client = { ...api(), chatAbort, chatSay: vi.fn(async (_channel: string, text: string) => text.startsWith('Stop') ? { ok: true, reply: 'Stopping.', action: 'stop' as const } : { ok: true }) }
  await sendBotMessage(client, store, 'one', 'First')
  await sendBotMessage(client, store, 'one', 'Then this')
  await sendBotMessage(client, store, 'one', 'Stop that')
  expect(chatAbort).toHaveBeenCalledWith('bot-one')
  expect(store.thread('one').busy).toBe(false)
  expect(store.thread('one').messages.at(-1)?.text).toBe('Stopping.')
  expect(store.thread('one').queued).toEqual([])
})

it('acknowledges at once without a voice, and the words go on after this turn', async () => {
  const store = createBotThreads()
  const client = { ...api(), chatSay: vi.fn(async () => ({ ok: false })) }
  await sendBotMessage(client, store, 'two', 'Find the postings')
  await sendBotMessage(client, store, 'two', 'Nothing running to take this')
  expect(store.thread('two').workLines.at(-1)).toBe(`said: ${threadT('en')('aside.next')}`)
  expect(store.thread('two').queued.map(message => message.draft)).toEqual(['Nothing running to take this'])
  store.setDraft('two', 'still typing')
  store.handleEvent({ type: 'chat:steer-returned', channel: 'bot-two', texts: ['Too late for that turn'] })
  expect(store.thread('two').queued.map(message => [message.draft, message.shown])).toEqual([['Nothing running to take this', true]])
  expect(store.thread('two').draft).toBe('still typing')
})

it('shows a queued message immediately while the previous request settles', async () => {
  const store = createBotThreads()
  const client = api()
  let release: () => void = () => undefined
  client.chatSend.mockImplementationOnce(() => new Promise<undefined>(resolve => { release = () => resolve(undefined) }))
  const first = sendBotMessage(client, store, 'one', 'First')
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Done' })
  store.setDraft('one', 'Second')
  await sendBotMessage(client, store, 'one', 'Second')
  expect(store.thread('one').draft).toBe('')
  expect(store.thread('one').messages.filter(m => m.role === 'user').map(m => m.text)).toEqual(['First', 'Second'])
  expect(store.thread('one').queued.map(one => [one.draft, !!one.shown])).toEqual([['Second', true]])
  release(); await first
  await flushQueuedBotMessages(client, store, 'one')
  expect(client.chatSend.mock.calls[1]?.[0]).toMatchObject({ message: 'Second' })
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
  expect(threadT('ko')('aside.next')).toBe('알겠어요. 지금 하던 거 끝나면 바로 할게요.')
})

it('empties the box after words sent mid-reply even when the box held spaces around them', async () => {
  const store = createBotThreads()
  const client = { ...api(), chatSay: vi.fn(async () => ({ ok: true })) }
  await sendBotMessage(client, store, 'one', 'Find the report')
  store.setDraft('one', 'All of this month \n')
  await sendBotMessage(client, store, 'one', 'All of this month')
  expect(store.thread('one').draft).toBe('')
})


it('reports attachment queues to the host and clears them after the continuation', async () => {
  const store = createBotThreads()
  const client = { ...api(), chatQueued: vi.fn(async () => undefined) }
  await sendBotMessage(client, store, 'one', 'First')
  await sendBotMessage(client, store, 'one', 'Then the attached file', [{ id: 'file', name: 'report.txt', size: 1 }])
  expect(client.chatQueued).toHaveBeenLastCalledWith('one', true)
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Done' })
  await flushQueuedBotMessages(client, store, 'one')
  expect(client.chatQueued).toHaveBeenLastCalledWith('one', false)
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Done' })
  await sendBotMessage(client, store, 'one', 'Next')
  await sendBotMessage(client, store, 'one', 'Another queued request')
  expect(client.chatQueued).toHaveBeenLastCalledWith('one', true)
})

it('sends words said after a finished short answer as their own turn once that turn ends, and still relays words said while it streams', async () => {
  const store = createBotThreads()
  let wrappingUp = false
  const chatSay = vi.fn<(channel: string, text: string) => Promise<{ ok: boolean }>>(async () => ({ ok: !wrappingUp }))
  const client = { ...api(), chatSay }
  await sendBotMessage(client, store, 'one', 'Fix the date to Dec 5')
  store.handleEvent({ type: 'bot:working', channel: 'bot-one', working: true })
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'I will fix the date' })
  await sendBotMessage(client, store, 'one', 'Make it Dec 6')
  expect(chatSay).toHaveBeenLastCalledWith('bot-one', 'Make it Dec 6')
  expect(store.thread('one').queued).toEqual([])
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: ' and remember it.\n\n' })
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: '', reset: true })
  expect(store.thread('one').busy).toBe(true)
  wrappingUp = true
  await sendBotMessage(client, store, 'one', 'What is the date now?')
  expect(store.thread('one').queued.map(message => message.draft)).toEqual(['What is the date now?'])
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Fixed to Dec 6.' })
  await flushQueuedBotMessages(client, store, 'one')
  expect(client.chatSend).toHaveBeenCalledTimes(1)
  store.handleEvent({ type: 'bot:working', channel: 'bot-one', working: false })
  await flushQueuedBotMessages(client, store, 'one')
  expect(client.chatSend).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(client.chatSend.mock.calls[1])).toContain('What is the date now?')
  expect(chatSay).toHaveBeenCalledTimes(2)
  expect(store.thread('one').queued).toEqual([])
})
