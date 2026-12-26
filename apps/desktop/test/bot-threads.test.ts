import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { RoomJobsDto, RoomPartDto } from '../src/shared/ipc-types-1.js'
import { botChannel, botOfChannel, createBotThreads } from '../src/renderer/src/lib/botThreads.js'
import { place } from '../src/shared/place.js'
import { answerText, drawnBubbles } from '../src/renderer/src/markdown.js'
import { roomActivity, roomWork } from '../src/renderer/src/lib/sentTurn.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')

const BOT = 'bot-abc-1'
const channel = botChannel(BOT)

describe('botThreads', () => {
  it('says one failure once, keeps its kind, and gives the message back to send again', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'Check Friday tables')
    store.handleEvent({ type: 'bot:working', channel, working: true })
    store.handleEvent({ type: 'chat:error', channel, message: 'stream disconnected before completion', kind: 'outage', provider: 'ChatGPT' })
    store.fail(BOT, 'stream disconnected before completion')
    const failed = store.thread(BOT).messages.filter(m => m.error)
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ errorKind: 'outage', provider: 'ChatGPT' })
    store.handleEvent({ type: 'bot:working', channel, working: false })
    const rows = store.thread(BOT).messages
    expect(store.failedAsks(BOT)).toEqual([{ text: 'Check Friday tables', attachments: [] }])
    expect(store.thread(BOT).messages).toBe(rows)
  })
  const stoppedAfter = (ask: string) => {
    const store = createBotThreads(BOT)
    store.load(BOT, [{ role: 'user', text: '어제 회의 몇 시였지?' }, { role: 'assistant', text: '오후 3시였어요.' }])
    store.begin(BOT, ask)
    store.handleEvent({ type: 'bot:working', channel, working: true })
    store.stop(BOT, '멈췄어요.', '멈췄어요.')
    return store
  }
  const earlier = [{ role: 'user' as const, text: '어제 회의 몇 시였지?' }, { role: 'assistant' as const, text: '오후 3시였어요.' }]
  const texts = (store: ReturnType<typeof createBotThreads>) => store.thread(BOT).messages.map(m => m.text)
  it('a stopped thread keeps its stop line until disk holds that very stop line, whatever the disk ends with', () => {
    const store = stoppedAfter('이번 달 카드값 얼마야?')
    const shown = ['어제 회의 몇 시였지?', '오후 3시였어요.', '이번 달 카드값 얼마야?', '멈췄어요.']
    store.load(BOT, earlier)
    expect(texts(store)).toEqual(shown)
    store.load(BOT, [...earlier, { role: 'user', text: '이번 달 카드값 얼마야?' }])
    expect(texts(store)).toEqual(shown)
    store.handleEvent({ type: 'chat:done', channel, text: '멈췄어요.', stop: 's-1' })
    store.load(BOT, earlier)
    expect(texts(store)).toEqual(shown)
    store.load(BOT, [...earlier, { role: 'user', text: '이번 달 카드값 얼마야?' }, { role: 'assistant', text: '오후 3시였어요.' }])
    expect(texts(store)).toEqual([...shown.slice(0, 3), '멈췄어요.'])
    store.load(BOT, [...earlier, { role: 'user', text: '이번 달 카드값 얼마야?' }, { id: 's-1', role: 'assistant', text: '멈췄어요.' }, { role: 'user', text: '다음 달 것도', inbox: 'i-later' }])
    expect(store.thread(BOT).messages.map(m => [m.text, m.inbox])).toEqual([...shown.map(text => [text, undefined]), ['다음 달 것도', 'i-later']])
  })
  it('a stopped thread takes the disk once the stop line is there, before or after the ask, and what lands after it', () => {
    const before = stoppedAfter('주말 날씨 알려줘')
    before.handleEvent({ type: 'chat:done', channel, text: '멈췄어요.', stop: 's-2' })
    before.load(BOT, [...earlier, { id: 's-2', role: 'assistant', text: '멈췄어요.' }, { role: 'user', text: '주말 날씨 알려줘' }])
    expect(texts(before)).toEqual(['어제 회의 몇 시였지?', '오후 3시였어요.', '멈췄어요.', '주말 날씨 알려줘'])
    const after = stoppedAfter('택배 도착 시간 알려줘')
    after.handleEvent({ type: 'chat:done', channel, text: '멈췄어요.', stop: 's-3' })
    after.load(BOT, [...earlier, { role: 'user', text: '택배 도착 시간 알려줘' }, { id: 's-3', role: 'assistant', text: '멈췄어요.' }, { role: 'assistant', text: '도윤이 찾아 왔어요. 내일 오전에 와요.' }])
    expect(texts(after)).toEqual([...earlier.map(m => m.text), '택배 도착 시간 알려줘', '멈췄어요.', '도윤이 찾아 왔어요. 내일 오전에 와요.'])
  })
  it('a stop the host stored nothing for leaves the disk in charge once the stop has ended', () => {
    const store = stoppedAfter('환율 알려줘')
    store.load(BOT, [...earlier, { role: 'user', text: '환율 알려줘' }, { role: 'assistant', text: '1달러에 1,385원이에요.' }])
    expect(texts(store).at(-1)).toBe('멈췄어요.')
    store.stopEnded(BOT)
    store.handleEvent({ type: 'chat:done', channel, text: '멈췄어요.', stop: 's-late' })
    store.load(BOT, [...earlier, { role: 'user', text: '환율 알려줘' }, { role: 'assistant', text: '1달러에 1,385원이에요.' }])
    expect(texts(store).at(-1)).toBe('1달러에 1,385원이에요.')
  })
  it('stops attributing model wait to a browser read that already completed', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'Inspect the report')
    store.handleEvent({ type: 'bot:step', channel, line: 'read_open_page: ' })
    expect(store.thread(BOT).awaitingModel).toBe(false)
    store.handleEvent({ type: 'bot:observed', channel })
    expect(store.thread(BOT).awaitingModel).toBe(true)
    expect(store.thread(BOT).workLines).toEqual(['read_open_page: '])
    store.handleEvent({ type: 'bot:step', channel, line: 'look: ' })
    expect(store.thread(BOT).awaitingModel).toBe(false)
  })
  it('receives an unattended task that starts while this view is idle', () => {
    const store = createBotThreads(BOT)
    store.handleEvent({ type: 'bot:working', channel, working: true })
    store.handleEvent({ type: 'chat:token', channel, text: 'Partial' })
    store.handleEvent({ type: 'chat:done', channel, text: 'Finished' })
    store.handleEvent({ type: 'bot:working', channel, working: false })
    expect(store.thread(BOT).messages).toEqual([{ role: 'assistant', text: 'Finished', streaming: false, at: expect.any(String) }])
  })
  it('keeps Stop available after an answer until the task releases its channel', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'Read activity and remark')
    store.handleEvent({ type: 'bot:working', channel, working: true })
    store.handleEvent({ type: 'chat:done', channel, text: 'Initial answer' })
    expect(store.thread(BOT).busy).toBe(true)
    store.carryOn(BOT)
    expect(store.thread(BOT).messages.at(-1)?.streaming).toBe(true)
    store.handleEvent({ type: 'chat:done', channel, text: 'Checked answer' })
    expect(store.thread(BOT).busy).toBe(true)
    store.handleEvent({ type: 'bot:working', channel, working: false })
    expect(store.thread(BOT).busy).toBe(false)
    expect(store.thread(BOT).messages.filter(m => m.role === 'assistant').map(m => m.text)).toEqual(['Initial answer', 'Checked answer'])
  })
  it('does not replace a completed reply with an older transcript read', () => {
    const store = createBotThreads(BOT)
    store.fresh(BOT)
    store.begin(BOT, 'Run the saved task')
    const before = store.thread(BOT).doneSeen
    store.handleEvent({ type: 'chat:done', channel, text: 'Connect an AI in Settings' })
    store.load(BOT, [], before)
    expect(store.thread(BOT).messages.at(-1)?.text).toBe('Connect an AI in Settings')
    expect(store.thread(BOT).doneSeen).toBeGreaterThan(before)
  })
  it('maps a channel back to its bot', () => {
    expect(botOfChannel(channel)).toBe(BOT)
    expect(botOfChannel('panel')).toBeNull()
  })

  it('keeps the selection and the draft without a view', () => {
    const store = createBotThreads(null)
    store.select(BOT)
    store.setDraft(BOT, 'half a question')
    expect(store.getSnapshot().selectedId).toBe(BOT)
    expect(store.thread(BOT).draft).toBe('half a question')
  })

  it('stores typing without notifying the conversation tree', () => {
    const store = createBotThreads(BOT)
    let notifications = 0
    let drafts = 0
    const unsubscribeDraft = store.subscribeDraft(() => drafts++)
    const unsubscribe = store.subscribe(() => notifications++)
    store.setDraft(BOT, 'a')
    store.setDraft(BOT, 'ab')
    store.setDraft(BOT, 'abc')
    expect(store.thread(BOT).draft).toBe('abc')
    expect(notifications).toBe(0)
    expect(drafts).toBe(3)
    unsubscribeDraft()
    store.setDraft(BOT, 'abcd')
    expect(drafts).toBe(3)
    unsubscribe()
  })

  it('keeps attachment drafts isolated across chat switches and clears only the sent chat', () => {
    const store = createBotThreads(BOT)
    const file = { id: 'attachment-one', name: 'brief.pdf', size: 100 }
    store.setAttachments(BOT, [file])
    store.select('other')
    expect(store.thread('other').attachments).toEqual([])
    store.select(BOT)
    expect(store.thread(BOT).attachments).toEqual([file])
    store.begin('other', 'A separate question')
    expect(store.thread(BOT).attachments).toEqual([file])
    store.begin(BOT, 'Read the file')
    expect(store.thread(BOT).attachments).toEqual([])
  })

  it('retains attachment IDs through sends, disk reloads and follow-up history', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'Read the attached file', ['cached-id'])
    store.handleEvent({ type: 'chat:done', channel, text: 'Read it.' })
    expect(store.begin(BOT, 'Now summarize it')[0]!.attachments).toEqual(['cached-id'])
    const reloaded = createBotThreads(BOT)
    reloaded.load(BOT, [{ role: 'user', text: 'Read the attached file', attachments: ['cached-id'] }, { role: 'assistant', text: 'Read it.' }])
    expect(reloaded.begin(BOT, 'Now summarize it')[0]!.attachments).toEqual(['cached-id'])
  })

  it('keeps selected conversation snapshots stable while another chat streams', () => {
    const store = createBotThreads(BOT)
    store.load(BOT, [{ role: 'assistant', text: 'settled answer' }])
    const selected = store.thread(BOT)
    store.begin('background', 'research')
    for (let i = 0; i < 100; i++) {
      store.handleEvent({ type: 'chat:token', channel: botChannel('background'), text: 'word ' })
      expect(store.getSnapshot().selectedId).toBe(BOT)
      expect(store.thread(BOT)).toBe(selected)
    }
    store.handleEvent({ type: 'chat:done', channel: botChannel('background'), text: 'finished' })
    expect(store.thread(BOT)).toBe(selected)
    store.select('background')
    expect(store.thread(store.getSnapshot().selectedId).messages.at(-1)?.text).toBe('finished')
  })

  it('keeps a turn in flight on top of a disk reload', () => {
    const store = createBotThreads(BOT)
    store.load(BOT, [{ role: 'user', text: 'old' }, { role: 'assistant', text: 'older answer' }])
    const history = store.begin(BOT, 'new question')
    expect(history).toEqual([{ role: 'user', text: 'old' }, { role: 'assistant', text: 'older answer' }])
    expect(store.thread(BOT).busy).toBe(true)
    expect(store.thread(BOT).draft).toBe('')
    store.handleEvent({ type: 'chat:token', channel, text: 'par' })
    store.load(BOT, [{ role: 'user', text: 'old' }, { role: 'assistant', text: 'older answer' }])
    const { messages } = store.thread(BOT)
    expect(messages.map((m) => m.text)).toEqual(['old', 'older answer', 'new question', 'par'])
    expect(messages[3]?.streaming).toBe(true)
  })

  it('lands tokens, steps and done with no listener attached', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'q')
    expect(store.handleEvent({ type: 'bot:step', channel, line: 'searching' })).toBe(BOT)
    expect(store.handleEvent({ type: 'chat:token', channel, text: 'a' })).toBe(BOT)
    expect(store.handleEvent({ type: 'chat:token', channel, text: 'b' })).toBe(BOT)
    expect(store.thread(BOT).workLines).toEqual(['searching'])
    expect(store.handleEvent({ type: 'chat:done', channel, text: 'ab?', options: ['a', 'b'] })).toBe(BOT)
    const thread = store.thread(BOT)
    expect(thread.busy).toBe(false)
    expect(thread.workLines).toEqual([])
    expect(thread.messages.at(-1)).toEqual({ role: 'assistant', text: 'ab?', streaming: false, options: ['a', 'b'], at: expect.any(String) })
  })

  it('does not duplicate a routine request persisted before its replay finishes', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'Run notices.')
    store.load(BOT, [{ role: 'user', text: 'Run notices.' }])
    expect(store.thread(BOT).messages.map((message) => message.text)).toEqual(['Run notices.', ''])
    store.handleEvent({ type: 'chat:done', channel, text: 'Finished notices.' })
    expect(store.thread(BOT).messages.map((message) => message.text)).toEqual(['Run notices.', 'Finished notices.'])
  })

  it('accepts a finished transcript before its done event without replaying the pending pair', () => {
    const store = createBotThreads(BOT)
    const completed = [{ role: 'user' as const, text: 'Run notices.' }, { role: 'assistant' as const, text: 'Finished notices.' }]
    store.begin(BOT, 'Run notices.')
    store.load(BOT, completed)
    store.handleEvent({ type: 'chat:done', channel, text: 'Finished notices.' })
    expect(store.thread(BOT).messages).toEqual(completed)
    store.begin(BOT, 'Run notices.')
    store.load(BOT, completed)
    expect(store.thread(BOT).messages).toHaveLength(4)
    expect(store.thread(BOT).messages.at(-1)?.streaming).toBe(true)
  })

  it('ignores events for a bot that is not busy and for other surfaces', () => {
    const store = createBotThreads(BOT)
    expect(store.handleEvent({ type: 'chat:token', channel, text: 'x' })).toBeNull()
    store.begin(BOT, 'q')
    expect(store.handleEvent({ type: 'chat:token', channel: 'panel', text: 'x' })).toBeNull()
    expect(store.thread(BOT).messages.at(-1)?.text).toBe('')
  })

  it('settles the seat on stop and on error', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'q')
    store.stop(BOT, 'Stopped.')
    expect(store.thread(BOT).busy).toBe(false)
    expect(store.thread(BOT).messages.at(-1)).toEqual({ role: 'assistant', text: 'Stopped.', streaming: false, at: expect.any(String) })
    store.begin(BOT, 'again')
    const turn = store.thread(BOT).turn
    store.handleEvent({ type: 'chat:error', channel, message: 'no engine' })
    expect(store.thread(BOT).busy).toBe(false)
    expect(store.thread(BOT).messages.at(-1)).toEqual({ role: 'assistant', text: 'no engine', error: true, at: expect.any(String), turn })
    expect(store.thread(BOT).turn).toBeUndefined()
  })

  it('adopts an answer that was already running elsewhere', () => {
    const store = createBotThreads(BOT)
    store.load(BOT, [{ role: 'user', text: 'q' }])
    store.adopt(BOT)
    expect(store.thread(BOT).busy).toBe(true)
    expect(store.thread(BOT).adopted).toBe(true)
    store.handleEvent({ type: 'chat:done', channel, text: 'late answer' })
    expect(store.thread(BOT).busy).toBe(false)
    expect(store.thread(BOT).adopted).toBe(false)
    expect(store.thread(BOT).messages.at(-1)?.text).toBe('late answer')
  })

  it('forgets a deleted bot and drops its selection', () => {
    const store = createBotThreads(BOT)
    store.setDraft(BOT, 'x')
    store.forget(BOT)
    expect(store.getSnapshot().selectedId).toBeNull()
    expect(store.thread(BOT).draft).toBe('')
  })
})

describe('stop leaves a mark the abort echo can read', () => {
  it('marks the thread stopped, ignores the echo as news, and keeps the mark until an explicit new request', () => {
    const store = createBotThreads('a')
    store.begin('a', 'what was decided?')
    store.stop('a', 'Stopped.')
    expect(store.thread('a').busy).toBe(false)
    expect(store.thread('a').stopped).toBe(true)
    expect(store.thread('a').startedAt).toBe(null)
    expect(store.handleEvent({ type: 'chat:done', channel: 'bot-a', text: '' })).toBe(null)
    expect(store.thread('a').messages.map((m) => m.text)).toEqual(['what was decided?', 'Stopped.'])
    store.begin('a', 'A new request')
    expect(store.thread('a').stopped).toBe(false)
  })

  it('counts completions nobody was waiting for, so an adopt in flight can stand down', () => {
    const store = createBotThreads('a')
    expect(store.thread('a').doneSeen).toBe(0)
    store.noteDone('a')
    expect(store.thread('a').doneSeen).toBe(1)
    store.begin('a', 'again')
    expect(store.thread('a').startedAt).not.toBe(null)
  })
})

describe('what the turn is doing lasts only while it runs', () => {
  it('drops the steps when the answer lands and keeps none on the answer', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'what did I do last week?')
    store.handleEvent({ type: 'bot:step', channel, line: 'open_page: https://one.example' })
    store.handleEvent({ type: 'bot:step', channel, line: 'press: #12' })
    store.handleEvent({ type: 'chat:token', channel, text: 'Last week you' })
    expect(store.thread(BOT).workLines).toEqual(['open_page: https://one.example', 'press: #12'])
    store.handleEvent({ type: 'chat:done', channel, text: 'Last week you fixed bugs.' })
    const settled = store.thread(BOT)
    expect(settled.busy).toBe(false)
    expect(settled.workLines).toEqual([])
    expect(settled.messages.some(message => 'work' in message)).toBe(false)
  })

  it(`keeps the whole turn's steps, not the last few`, () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'q')
    for (let i = 0; i < 12; i++) store.handleEvent({ type: 'bot:step', channel, line: `press: #${i}` })
    expect(store.thread(BOT).workLines).toHaveLength(12)
  })
})

describe('words written before an action', () => {
  it('become the turn\'s stored first line in place when the action begins, and the answer lands in a new row under it', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'q')
    store.handleEvent({ type: 'chat:token', channel, text: 'Let me check the page.' })
    store.handleEvent({ type: 'chat:first', channel, id: 't-9', key: 'first:t-9', text: 'Let me check the page.' })
    const thread = store.thread(BOT)
    expect(thread.messages.map(({ role, text, key, streaming, progress }) => ({ role, text, key, streaming, progress }))).toEqual([
      { role: 'user', text: 'q', key: undefined, streaming: undefined, progress: undefined },
      { role: 'assistant', text: 'Let me check the page.', key: 'first:t-9', streaming: undefined, progress: undefined },
      { role: 'assistant', text: '', key: undefined, streaming: true, progress: undefined },
    ])
    expect(thread.workLines).toEqual([])
    store.handleEvent({ type: 'chat:done', channel, text: 'The page says nine.' })
    expect(store.thread(BOT).messages.map(message => message.text)).toEqual(['q', 'Let me check the page.', 'The page says nine.'])
    expect(store.thread(BOT).messages.some(message => message.progress)).toBe(false)
  })
})

describe('a question\'s options', () => {
  it('land on the question\'s own row, and never on a stopped thread', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'q')
    store.handleEvent({ type: 'chat:done', channel, text: 'Morning or evening?', options: ['Morning', 'Evening'] })
    expect(store.thread(BOT).messages.at(-1)?.options).toEqual(['Morning', 'Evening'])

    store.begin(BOT, 'q2')
    store.stop(BOT, 'stopped')
    store.handleEvent({ type: 'chat:done', channel, text: 'Which one?', options: ['x', 'y'] })
    expect(store.thread(BOT).messages.some(message => message.text === 'Which one?')).toBe(false)
  })
})

describe('no draft is held for a check', () => {
  it('a kept first line stays on its own row, the message carries no checking mark, and the answer arrives once after it', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'Summarize last week')
    store.handleEvent({ type: 'bot:working', channel, working: true })
    store.handleEvent({ type: 'chat:token', channel, text: 'Draft total: 58 hr' })
    store.handleEvent({ type: 'chat:first', channel, id: 't-4', key: 'first:t-4', text: 'Draft total: 58 hr' })
    store.carryOn(BOT)
    store.handleEvent({ type: 'bot:step', channel, line: 'note: Checking the result against your request' })
    expect(store.thread(BOT).messages.filter(m => m.role === 'assistant').map(m => m.text)).toEqual(['Draft total: 58 hr', ''])
    expect(store.thread(BOT).messages.some(m => 'checking' in m)).toBe(false)
    store.handleEvent({ type: 'chat:done', channel, text: 'Checked total: 58 hr' })
    expect(store.thread(BOT).messages.filter(m => m.role === 'assistant').map(m => m.text)).toEqual(['Draft total: 58 hr', 'Checked total: 58 hr'])
  })

  it('does not repeat a question when the thread on disk also holds words sent while it was answered', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, 'Find the postings')
    store.handleEvent({ type: 'chat:token', channel, text: 'Found three' })
    store.load(BOT, [{ role: 'user', text: 'Find the postings' }, { role: 'user', text: 'Only Seoul' }, { role: 'assistant', text: 'Found three' }])
    expect(store.thread(BOT).messages.map((m) => m.text)).toEqual(['Find the postings', 'Only Seoul', 'Found three'])
  })
})

it('stops the delegated task immediately and ignores its late working notification until a new request', () => {
  const store = createBotThreads()
  store.begin('stop-task', 'Read the items')
  store.handleEvent({ type: 'bot:working', channel: 'bot-stop-task', working: true })
  store.stop('stop-task', 'Stopped')
  expect(store.thread('stop-task').busy).toBe(false)
  store.handleEvent({ type: 'bot:working', channel: 'bot-stop-task', working: true })
  expect(store.thread('stop-task').busy).toBe(false)
  store.begin('stop-task', 'A new explicit request')
  expect(store.thread('stop-task').busy).toBe(true)
  expect(store.thread('stop-task').stopped).toBe(false)
})

it('reads every stored turn back once, in stored order: a kept first line, the answer under it and a message sent between turns', () => {
  const store = createBotThreads(BOT)
  store.load(BOT, [
    { role: 'user', text: 'Q' },
    { role: 'assistant', text: 'Looking at the shed list.', key: 'first:t-1' },
    { role: 'assistant', text: 'The shed has two ladders.' },
    { role: 'user', text: 'Next' },
    { role: 'assistant', text: 'Done.' },
  ])
  expect(store.thread(BOT).messages.map(message => message.text)).toEqual(['Q', 'Looking at the shed list.', 'The shed has two ladders.', 'Next', 'Done.'])
})

it('keeps live steering progress separate from the final answer suffix', () => {
  const store = createBotThreads(BOT)
  store.begin(BOT, 'Start')
  store.handleEvent({ type: 'chat:token', channel, text: 'A ' })
  store.noteUser(BOT, 'Q')
  store.handleEvent({ type: 'chat:token', channel, text: 'B' })
  store.handleEvent({ type: 'chat:done', channel, text: 'A B' })
  expect(store.thread(BOT).messages.map(message => message.text)).toEqual(['Start', 'A B', 'Q'])
})
it('shows no suggestion tail under messages sent while the replies block streamed', () => {
  for (const cut of ['Counted.\n\n```replies\nMore', 'Counted.\n\n``']) {
    const full = 'Counted.\n\n```replies\nMore\nThemes\n```', store = createBotThreads(BOT)
    store.begin(BOT, 'Count')
    store.handleEvent({ type: 'chat:token', channel, text: cut })
    store.noteUser(BOT, 'Q')
    store.handleEvent({ type: 'chat:token', channel, text: full.slice(cut.length, -4) })
    expect(store.thread(BOT).messages.map(m => [m.role, !!m.streaming])).toEqual([['user', false], ['assistant', true], ['user', false]])
    store.noteUser(BOT, 'R')
    store.handleEvent({ type: 'chat:done', channel, text: full })
    expect(store.thread(BOT).messages.map(m => answerText(m.text))).toEqual(['Count', 'Counted.', 'Q', 'R'])
    expect(store.thread(BOT).messages.some(m => m.streaming)).toBe(false)
  }
})
it('keeps the full answer suggestions as chips under a mid-stream tail', () => {
  const store = createBotThreads(BOT)
  store.begin(BOT, 'Start')
  store.handleEvent({ type: 'chat:token', channel, text: 'A ' })
  store.noteUser(BOT, 'Q')
  store.handleEvent({ type: 'chat:token', channel, text: 'B\n\n```replies\nX' })
  expect(answerText(store.thread(BOT).messages[1]!.text)).toBe('A B')
  store.handleEvent({ type: 'chat:done', channel, text: 'A B\n\n```replies\nX\nY\n```' })
  const last = store.thread(BOT).messages[1]!.text
  expect([answerText(last), drawnBubbles({ text: last }, 'en')]).toEqual(['A B', ['A B']])
})

it('keeps each reply under its own question when three messages are sent back to back', () => {
  const store = createBotThreads(BOT)
  store.begin(BOT, 'Q1')
  store.handleEvent({ type: 'chat:token', channel, text: '2' })
  store.noteUser(BOT, 'Q2')
  store.handleEvent({ type: 'chat:token', channel, text: '예요.' })
  store.noteUser(BOT, 'Q3')
  store.handleEvent({ type: 'chat:done', channel, text: '2예요.' })
  expect(store.thread(BOT).messages.map(m => m.text)).toEqual(['Q1', '2예요.', 'Q2', 'Q3'])
  store.handleEvent({ type: 'bot:working', channel, working: true })
  store.handleEvent({ type: 'chat:token', channel, text: '4예요.' })
  expect(store.thread(BOT).messages.map(m => m.text)).toEqual(['Q1', '2예요.', 'Q2', '4예요.', 'Q3'])
})
it('does not cut a streaming table at a follow-up, live or after a reload', () => {
  const table = '| n | item |\n|---|---|\n| 4 | 물티슈 |\n| 5 | 쓰레기봉투 |'
  const store = createBotThreads(BOT)
  store.begin(BOT, 'List')
  store.handleEvent({ type: 'chat:token', channel, text: table.slice(0, 30) })
  store.noteUser(BOT, 'If it rains?')
  store.handleEvent({ type: 'chat:token', channel, text: table.slice(30) })
  expect(store.thread(BOT).messages.map(m => m.text)).toEqual(['List', table, 'If it rains?'])
  store.load(BOT, [{ role: 'user', text: 'List', at: '2026-11-15T00:00:00Z' }, { role: 'user', text: 'If it rains?', aside: true }])
  expect(store.thread(BOT).messages.map(m => m.text)).toEqual(['List', table, 'If it rains?'])
  const saved = createBotThreads(BOT)
  saved.load(BOT, [
    { role: 'user', text: 'List' },
    { role: 'user', text: 'If it rains?', aside: true },
    { role: 'user', text: 'And snow?', aside: true },
    { role: 'assistant', text: table },
    { role: 'assistant', text: 'Rain list.' },
    { role: 'assistant', text: 'Snow list.' },
  ])
  expect(saved.thread(BOT).messages.map(m => m.text)).toEqual(['List', table, 'If it rains?', 'Rain list.', 'And snow?', 'Snow list.'])
})

it('shows a saved failed turn as an error after a reload and keeps it out of the next request', () => {
  const store = createBotThreads(BOT)
  store.load(BOT, [{ role: 'user', text: '회의록 정리해줘' }, { role: 'assistant', text: 'Invalid model', error: true, errorKind: 'unknown', provider: 'Claude' }])
  expect(store.thread(BOT).messages.at(-1)).toMatchObject({ role: 'assistant', text: 'Invalid model', error: true, errorKind: 'unknown', provider: 'Claude' })
  expect(store.begin(BOT, '다시').map(turn => turn.text)).toEqual(['회의록 정리해줘'])
})

it('a turn that ends on its own working release still closes its streaming row when no handed-over job is involved', () => {
  const store = createBotThreads('own-release')
  store.begin('own-release', 'Ask the planner bot')
  store.handleEvent({ type: 'bot:working', channel: 'bot-own-release', working: false })
  expect(store.thread('own-release').busy).toBe(false)
  expect(store.thread('own-release').messages.some(m => m.streaming)).toBe(false)
})

describe('a group member\'s reply that is still streaming', () => {
  it('stays where its words began when the person writes under it, through a reload from disk, and ends in the same place', () => {
    const room = 'group-hike', store = createBotThreads(room), a = place(room, 'ara').channel, ara = { id: 'ara', name: '아라' }
    store.load(room, [{ id: 'q1', role: 'user', text: '주말에 등산 갈 사람?', at: '2026-12-20T03:00:01.000Z' }])
    store.handleEvent({ type: 'chat:token', channel: a, text: '일요일 오후 ', by: ara })
    store.handleEvent({ type: 'chat:token', channel: a, text: '관악산 코스가 ', by: ara })
    store.begin(room, '아 근데 비 온대')
    const drawn = () => store.thread(room).messages.filter(m => m.text).map(m => `${m.by?.name ?? '나'}: ${m.text}`)
    expect(drawn()).toEqual(['나: 주말에 등산 갈 사람?', '아라: 일요일 오후 관악산 코스가 ', '나: 아 근데 비 온대'])
    store.handleEvent({ type: 'bot:working', channel: botChannel(room), working: false })
    store.load(room, [{ id: 'q1', role: 'user', text: '주말에 등산 갈 사람?', at: '2026-12-20T03:00:01.000Z' }, { id: 'q2', role: 'user', text: '아 근데 비 온대', at: '2026-12-20T03:00:06.000Z' }])
    expect(drawn()).toEqual(['나: 주말에 등산 갈 사람?', '아라: 일요일 오후 관악산 코스가 ', '나: 아 근데 비 온대'])
    store.handleEvent({ type: 'chat:token', channel: a, text: '좋아요.', by: ara })
    store.handleEvent({ type: 'chat:done', channel: a, text: '일요일 오후 관악산 코스가 좋아요.', by: ara })
    expect(drawn()).toEqual(['나: 주말에 등산 갈 사람?', '아라: 일요일 오후 관악산 코스가 좋아요.', '나: 아 근데 비 온대'])
    store.load(room, [{ id: 'q1', role: 'user', text: '주말에 등산 갈 사람?', at: '2026-12-20T03:00:01.000Z' }, { id: 'r1', role: 'assistant', text: '일요일 오후 관악산 코스가 좋아요.', at: '2026-12-20T03:00:04.000Z', by: ara }, { id: 'q2', role: 'user', text: '아 근데 비 온대', at: '2026-12-20T03:00:06.000Z' }])
    expect(drawn()).toEqual(['나: 주말에 등산 갈 사람?', '아라: 일요일 오후 관악산 코스가 좋아요.', '나: 아 근데 비 온대'])
  })

  it('two members still writing under the same message keep the order they started in through a reload from disk', () => {
    const room = 'group-picnic', store = createBotThreads(room), sol = { id: 'sol', name: '솔' }, bom = { id: 'bom', name: '봄' }
    const asked = [{ id: 'p1', role: 'user' as const, text: '토요일 소풍 장소 골라줘', at: '2026-12-20T05:00:01.000Z' }]
    store.load(room, asked)
    store.handleEvent({ type: 'chat:token', channel: place(room, 'sol').channel, text: '한강공원이 ', by: sol })
    store.handleEvent({ type: 'chat:token', channel: place(room, 'bom').channel, text: '올림픽공원은 ', by: bom })
    const drawn = () => store.thread(room).messages.filter(m => m.text).map(m => `${m.by?.name ?? '나'}: ${m.text}`)
    const live = ['나: 토요일 소풍 장소 골라줘', '솔: 한강공원이 ', '봄: 올림픽공원은 ']
    expect(drawn()).toEqual(live)
    store.load(room, asked)
    expect(drawn()).toEqual(live)
    store.load(room, asked)
    expect(drawn()).toEqual(live)
  })

  it('in a one-to-one room, words shown before a later step stay as a row where they were, and the next words stream under what the person said meanwhile', () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, '우산 재고 몇 개야?')
    store.handleEvent({ type: 'chat:token', channel, text: '재고표부터 볼게요.' })
    store.handleEvent({ type: 'chat:first', channel, id: 'f1', key: 'first:f1', text: '재고표부터 볼게요.' })
    store.handleEvent({ type: 'chat:token', channel, text: '지난달 표도 볼게요. 조금만요.' })
    store.noteUser(BOT, '창고 B 것만', [], true)
    store.handleEvent({ type: 'chat:first', channel, id: 'f2', key: 'first:f2', text: '지난달 표도 볼게요. 조금만요.' })
    store.handleEvent({ type: 'chat:token', channel, text: '창고 B 우산은 ' })
    store.handleEvent({ type: 'chat:token', channel, text: '12개예요.' })
    expect(store.thread(BOT).messages.map(m => [m.text, !!m.streaming])).toEqual([['우산 재고 몇 개야?', false], ['재고표부터 볼게요.', false], ['지난달 표도 볼게요. 조금만요.', false], ['창고 B 것만', false], ['창고 B 우산은 12개예요.', true]])
    store.handleEvent({ type: 'chat:done', channel, text: '창고 B 우산은 12개예요. [재고표](https://stock.example/b)' })
    expect(store.thread(BOT).messages.map(m => m.text)).toEqual(['우산 재고 몇 개야?', '재고표부터 볼게요.', '지난달 표도 볼게요. 조금만요.', '창고 B 것만', '창고 B 우산은 12개예요. [재고표](https://stock.example/b)'])
  })
})

it('no event takes shown words back: every bot row only grows from what it showed until it is stored', () => {
  const store = createBotThreads(BOT)
  store.begin(BOT, '옥상 텃밭 물 주는 날 정해줘')
  const drawn = (): string[] => store.thread(BOT).messages.filter(m => m.role === 'assistant').map(m => m.text)
  let before = drawn()
  for (const event of [
    { type: 'chat:token', channel, text: '물 주는 날부터 ' }, { type: 'chat:token', channel, text: '정할게요. 요일을 볼게요.' },
    { type: 'chat:first', channel, id: 'w1', key: 'first:w1', text: '물 주는 날부터 정할게요. 요일을 볼게요.' },
    { type: 'bot:step', channel, line: 'read_file: 텃밭.md' },
    { type: 'chat:token', channel, text: '화요일이랑 ' }, { type: 'chat:token', channel, text: '금요일이 좋아요.' },
    { type: 'chat:done', channel, text: '화요일이랑 금요일이 좋아요. [텃밭 메모](https://garden.example/roof)' },
  ] as const) {
    store.handleEvent(event)
    const now = drawn()
    before.forEach((text, at) => expect(now[at]?.startsWith(text), `${event.type} after "${text}"`).toBe(true))
    before = now
  }
  expect(before).toEqual(['물 주는 날부터 정할게요. 요일을 볼게요.', '화요일이랑 금요일이 좋아요. [텃밭 메모](https://garden.example/roof)'])
})

it('every row the live thread creates carries its time from creation', () => {
  const store = createBotThreads()
  const channel = botChannel('live-at')
  store.begin('live-at', '안녕')
  store.handleEvent({ type: 'chat:first', channel, id: 't1', key: 'first:t1', text: '찾아볼게요.' })
  store.handleEvent({ type: 'chat:token', channel, text: '찾았어요.' })
  store.noteUser('live-at', '하나 더')
  for (const message of store.thread('live-at').messages) expect(Date.parse(message.at ?? '')).not.toBeNaN()
})

describe('the bot\'s own part on the status line', () => {
  const own = (state: RoomPartDto['state'], step?: string, maker = BOT): RoomJobsDto => ({ jobs: [{ id: 'j1', parts: [{ id: 'm1', brief: '텃밭 물주기 표', state, own: true, receiver: { id: maker, name: '' }, ...(step ? { step } : {}) }] }] })
  const rows = (store: ReturnType<typeof createBotThreads>, jobs: RoomJobsDto, room = BOT, bots: { id: string; name: string }[] = []) => {
    const work = roomWork(store.thread(room), jobs, room), group = bots.length > 0
    const html = renderToStaticMarkup(createElement(BotMessages, { messages: store.thread(room).messages, self: { id: room, name: '이랑' }, bots: bots as never, ...work }))
    expect(html).not.toMatch(/data-testid="job-card"|activity-|bots-typing/)
    const now = roomActivity(threadT('ko'), store.thread(room).messages, work, group ? undefined : { id: room, name: '이랑' }, new Map(bots.map(bot => [bot.id, bot.name])))
    return [...[...html.matchAll(/class="bubble-msg (user|assistant)/g)].map(match => match[1]), ...now ? [`${now.names} ${now.label}`] : []]
  }
  const acked = () => {
    const store = createBotThreads(BOT)
    store.begin(BOT, '텃밭 물주기 표 파일로 만들어 줘')
    store.handleEvent({ type: 'bot:working', channel, working: true })
    store.handleEvent({ type: 'chat:first', channel, id: 'a1', key: 'k1', text: '물주기 표부터 만들게요.' })
    store.handleEvent({ type: 'chat:done', channel, text: '', key: 'k1' })
    store.handleEvent({ type: 'bot:working', channel, working: false })
    return store
  }
  it('stays above the input with the step it is on while a question is asked, answered and landed, and is gone when the part is done', () => {
    const store = acked(), saving = own('running', 'file_create_copy: 물주기.csv')
    const line = ['이랑 물주기.csv 저장하는 중']
    expect(rows(store, saving)).toEqual(['user', 'assistant', ...line])
    store.begin(BOT, '상추는 며칠마다 물 줘?')
    store.handleEvent({ type: 'bot:working', channel, working: true })
    expect(rows(store, saving)).toEqual(['user', 'assistant', 'user', ...line])
    store.handleEvent({ type: 'bot:observed', channel })
    store.handleEvent({ type: 'chat:token', channel, text: '이틀에 한 번이면 돼요.' })
    store.handleEvent({ type: 'chat:done', channel, text: '이틀에 한 번이면 돼요.' })
    store.handleEvent({ type: 'bot:working', channel, working: false })
    expect(store.thread(BOT).busy).toBe(false)
    expect(rows(store, saving)).toEqual(['user', 'assistant', 'user', 'assistant', ...line])
    expect(rows(store, own('done'))).toEqual(['user', 'assistant', 'user', 'assistant'])
  })
  it('comes back after a reload from the room\'s jobs alone, without taking the slot the next message needs', () => {
    const store = createBotThreads(BOT)
    store.load(BOT, [{ role: 'user', text: '텃밭 물주기 표 파일로 만들어 줘' }, { role: 'assistant', text: '물주기 표부터 만들게요.' }])
    expect(rows(store, own('running', 'file_create_copy: 물주기.csv'))).toEqual(['user', 'assistant', '이랑 물주기.csv 저장하는 중'])
    expect(rows(store, own('running'))).toEqual(['user', 'assistant', '이랑 입력 중'])
    expect(store.thread(BOT).busy).toBe(false)
  })
  it('goes with the person\'s stop at once', () => {
    const store = acked()
    store.stop(BOT, '멈췄어요.', '멈췄어요.')
    expect(rows(store, own('running', 'file_create_copy: 물주기.csv'))).toEqual(['user', 'assistant', 'assistant'])
  })
  it('in a group room names the member doing the work, beside another member\'s answer', () => {
    const room = 'grp-garden', maker = { id: 'bot-leaf', name: '새순' }, other = { id: 'bot-dew', name: '이슬' }
    const store = createBotThreads(room)
    store.load(room, [{ role: 'user', text: '새순아 물주기 표 만들어 줘' }, { role: 'assistant', text: '표부터 만들게요.', by: maker }, { role: 'user', text: '이슬아 내일 비 와?' }])
    store.handleEvent({ type: 'chat:done', channel: `bot-${room}@${other.id}`, by: other, text: '내일은 맑아요.' })
    const jobs = own('running', 'file_create_copy: 물주기.csv', maker.id)
    expect(rows(store, jobs, room, [maker, other])).toEqual(['user', 'assistant', 'user', 'assistant', '새순 물주기.csv 저장하는 중'])
    expect(roomWork(store.thread(room), jobs, room)).toMatchObject({ busy: false, makers: [maker.id] })
  })
})
