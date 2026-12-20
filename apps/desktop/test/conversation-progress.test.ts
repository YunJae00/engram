import { expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { appendBotTurn, EMPTY_REPLY, readBotTranscript } from 'core'
import type { EngramEvent } from '../src/shared/types.js'
const heard = vi.hoisted(() => ({ events: [] as unknown[], tap: undefined as undefined | ((event: never) => void) }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: (event: never) => { heard.events.push(event); heard.tap?.(event) } }))
import { createBotThreads } from '../src/renderer/src/lib/botThreads.js'
import { conversationProgress, shownAt, stopTurn } from '../src/main/conversation-progress.js'
import { setup } from './task-runner-fixture.js'

it('keeps the kept first line and steering in chronological order through completion, reload, and the next question', () => {
  const store = createBotThreads()
  store.begin('one', 'Read all four items')
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'Two items are confirmed; checking the remaining two.' })
  store.handleEvent({ type: 'chat:first', channel: 'bot-one', id: 't-1', key: 'first:t-1', text: 'Two items are confirmed; checking the remaining two.' })
  store.noteUser('one', 'Include the dates', [], true)
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'All four items and their dates are confirmed.' })
  const expected = ['Read all four items', 'Two items are confirmed; checking the remaining two.', 'Include the dates', 'All four items and their dates are confirmed.']
  expect(store.thread('one').messages.map(m => m.text)).toEqual(expected)
  const disk = store.thread('one').messages
  store.load('one', disk)
  expect(store.thread('one').messages[1]).toMatchObject({ key: 'first:t-1', text: expected[1] })
  expect(store.thread('one').messages[1]?.progress).toBeUndefined()
  const history = store.begin('one', 'Which is newest?')
  expect(history.map(message => message.text)).toEqual(expected)
  expect(store.thread('one').messages.slice(0, 4).map(m => m.text)).toEqual(expected)
})

it('does not repeat a partial streamed answer when steering arrives before its final event', () => {
  const store = createBotThreads()
  store.begin('one', 'Read the items')
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'Checked two. ' })
  store.noteUser('one', 'Only show titles')
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'The titles are A and B.' })
  store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Checked two. The titles are A and B.' })
  expect(store.thread('one').messages.map(m => m.text)).toEqual(['Read the items', 'Checked two. The titles are A and B.', 'Only show titles'])
})

it('reads a stored first line and the answer under it back as the two rows they are, even when the answer repeats its words', () => {
  const store = createBotThreads()
  store.load('one', [{ role: 'user', text: 'Q' }, { role: 'assistant', text: 'Checking the bins.', key: 'first:t-2' }, { role: 'assistant', text: 'Checking the bins. Both are empty.' }])
  expect(store.thread('one').messages.map(m => m.text)).toEqual(['Q', 'Checking the bins.', 'Checking the bins. Both are empty.'])
})

it('keeps a mid-stream message under the first line and above the answer it shaped after reload', () => {
  const store = createBotThreads()
  const full = 'Counted to thirty.\n\n```replies\nMore up to 50\nThanks\n```'
  store.load('one', [
    { role: 'user', text: 'Count to thirty' }, { role: 'assistant', text: 'Counting now.', key: 'first:t-3' },
    { role: 'user', text: 'Then only the even ones', aside: true }, { role: 'assistant', text: full },
    { role: 'user', text: 'Kings please' }, { role: 'assistant', text: 'Here are the kings.' },
  ])
  expect(store.thread('one').messages.map(m => m.text)).toEqual(['Count to thirty', 'Counting now.', 'Then only the even ones', full, 'Kings please', 'Here are the kings.'])
  expect(store.thread('one').messages[3]!.progress).toBeUndefined()
})

it('a stop after the first text stores only the stop line, not the streamed words', async () => {
  const { paths } = await setup(async () => undefined)
  const progress = conversationProgress()
  heard.tap = event => progress.observe(event as EngramEvent)
  heard.events.length = 0
  await appendBotTurn(paths, 'x', { role: 'user', text: '지난달 택배비 영수증 다 더해줘', at: 'a' })
  progress.observe({ type: 'chat:token', channel: 'bot-x', text: '영수증 열두 장 중 일곱 장까지 더했어요' })
  await stopTurn(paths, 'bot-x', '멈췄어요.')
  expect((await readBotTranscript(paths, 'x')).map(t => [t.role, t.text, !!t.progress])).toEqual([
    ['user', '지난달 택배비 영수증 다 더해줘', false], ['assistant', '멈췄어요.', false],
  ])
  const line = (await readBotTranscript(paths, 'x')).at(-1)!
  expect(heard.events.at(-1)).toEqual({ type: 'chat:done', channel: 'bot-x', text: '멈췄어요.', stop: line.id })
  expect(line.id).toBeTruthy()
  heard.tap = undefined
})

it('a stop before any text stores only the stop line, once', async () => {
  const { paths } = await setup(async () => undefined)
  const progress = conversationProgress()
  heard.tap = event => progress.observe(event as EngramEvent)
  await appendBotTurn(paths, 'y', { role: 'user', text: '다음 분기 출장 일정 짜줘', at: 'a' })
  await stopTurn(paths, 'bot-y', '멈췄어요.')
  expect((await readBotTranscript(paths, 'y')).map(t => [t.role, t.text])).toEqual([['user', '다음 분기 출장 일정 짜줘'], ['assistant', '멈췄어요.']])
  heard.tap = undefined
})

it('stores no interim words in any language when a step follows them or the turn fails', async () => {
  const { paths } = await setup(async () => undefined)
  const progress = conversationProgress()
  heard.tap = event => progress.observe(event as EngramEvent)
  for (const text of ['Q3 shipping totals: 4 of 9 sheets read', '시트 아홉 개 중 네 개 읽었어요']) {
    progress.observe({ type: 'chat:token', channel: 'bot-z', text })
    progress.observe({ type: 'bot:step', channel: 'bot-z', line: 'read_file: 3분기.xlsx' })
  }
  progress.observe({ type: 'chat:token', channel: 'bot-z', text: '마지막 시트만 남았어요' })
  progress.observe({ type: 'chat:error', channel: 'bot-z', message: 'x' })
  progress.observe({ type: 'chat:done', channel: 'bot-z', text: '' })
  expect(await readBotTranscript(paths, 'z')).toEqual([])
  heard.tap = undefined
})

it('a turn interrupted twice stores one failed row and no host closing line', async () => {
  for (const asked of ['Tell me more', '더 알려줘']) {
    const t = await setup(async () => undefined)
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: asked, at: 'a' })
    await t.chat(asked)
    await t.settle('failed')
    expect(t.events.filter(e => e.type === 'chat:done')).toEqual([])
    expect(t.events.filter(e => e.type === 'chat:error')).toHaveLength(1)
    expect((await readBotTranscript(t.paths, 'bot-1')).map(turn => [turn.role, turn.text, !!turn.error])).toEqual([['user', asked, false], ['assistant', EMPTY_REPLY, true]])
  }
})

it('writes no outcome for a turn the person stopped', async () => {
  const t = await setup(async (_request, _turn, _extra, runner) => { await runner.stopChannel('bot-bot-1'); return undefined })
  await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: 'Tell me more', at: 'a' })
  await t.chat('Tell me more')
  await t.settle('stopped')
  expect((await readBotTranscript(t.paths, 'bot-1')).map(turn => turn.role)).toEqual(['user'])
})

it('keeps words the running turn absorbed in place after reload, with the host\'s reply under them', () => {
  const store = createBotThreads()
  store.load('one', [
    { role: 'user', text: '봇 3개로 서울 부산 제주 날씨 조사해줘' }, { role: 'assistant', text: '봇들한테 나눠 맡길게요.', progress: true },
    { role: 'user', text: '아 대구도 추가해', aside: true }, { role: 'assistant', text: '대구도 넣을게요.', progress: true, aside: true },
    { role: 'assistant', text: '네 도시 날씨예요.\n\n| 도시 | 날씨 |' },
  ])
  expect(store.thread('one').messages.map(m => m.text)).toEqual(['봇 3개로 서울 부산 제주 날씨 조사해줘', '봇들한테 나눠 맡길게요.', '아 대구도 추가해', '대구도 넣을게요.', '네 도시 날씨예요.\n\n| 도시 | 날씨 |'])
})

it('keeps words that are not handed to the running turn below its answer', () => {
  const store = createBotThreads()
  store.begin('one', 'Read the items')
  store.noteUser('one', 'Then look at this file')
  store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'The items are A and B.' })
  expect(store.thread('one').messages.map(m => m.text)).toEqual(['Read the items', 'The items are A and B.', 'Then look at this file'])
  const other = createBotThreads()
  other.begin('one', 'Read the items')
  other.noteUser('one', 'Only titles', [], true)
  expect(other.thread('one').messages.map(m => m.text)).toEqual(['Read the items', 'Only titles', ''])
  other.seatUser('one', 'Only titles', 'i-titles', true)
  expect(other.thread('one').messages.map(m => m.text)).toEqual(['Read the items', '', 'Only titles'])
  expect(other.thread('one').messages.at(-1)).toMatchObject({ inbox: 'i-titles' })
  expect(other.thread('one').messages.at(-1)?.aside).toBeUndefined()
  expect(other.thread('one').waiting).toEqual(['i-titles'])
  other.put('one', { role: 'user', text: 'Only titles', inbox: 'i-titles', key: 'inbox:i-titles', at: '2026-12-15T01:00:00.000Z' })
  expect(other.thread('one').messages.map(m => [m.text, m.key])).toEqual([['Read the items', undefined], ['', undefined], ['Only titles', 'inbox:i-titles']])
  const early = createBotThreads()
  early.begin('one', 'Read the items')
  early.noteUser('one', 'Only titles', [], true)
  early.put('one', { role: 'user', text: 'Only titles', inbox: 'i-titles', key: 'inbox:i-titles' })
  early.seatUser('one', 'Only titles', 'i-titles', true)
  expect(early.thread('one').messages.map(m => [m.text, m.key])).toEqual([['Read the items', undefined], ['', undefined], ['Only titles', 'inbox:i-titles']])
})

it('no process code writes an interim sentence of a model to a stored thread', () => {
  const roots = ['src/main', '../../packages/core/src'].map(dir => join(import.meta.dirname, '..', dir))
  const files = roots.flatMap(root => readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => /\.ts$/.test(file) && !/\.test\./.test(file)).map(file => join(root, file)))
  const writes = files.flatMap(file => readFileSync(file, 'utf8').split('appendBotTurn(').slice(1).map(call => [file, call.slice(0, call.search(/\)\s*\n/) + 1)]))
  expect(writes.length).toBeGreaterThan(3)
  expect(writes.filter(([, call]) => /\bprogress\b(?!Work)/.test(call!))).toEqual([])
})

it('a reply\'s start is when its own words began: a group member\'s delivered reply, a kept first line and a reset each end the old start', () => {
  const watch = conversationProgress(), lane = 'bot-group-x@ara', at = (iso: string) => vi.setSystemTime(new Date(iso))
  at('2026-12-20T03:00:01.000Z'); watch.observe({ type: 'chat:token', channel: lane, text: '토요일이 좋아요.' } as EngramEvent)
  at('2026-12-20T03:00:02.000Z'); watch.observe({ type: 'chat:done', channel: lane, text: '토요일이 좋아요.', by: { id: 'ara', name: '아라' } } as EngramEvent)
  at('2026-12-20T03:05:00.000Z'); watch.observe({ type: 'chat:token', channel: lane, text: '달력부터 볼게요.' } as EngramEvent)
  expect(shownAt(lane)).toBe('2026-12-20T03:05:00.000Z')
  at('2026-12-20T03:05:03.000Z'); watch.observe({ type: 'chat:first', channel: lane, id: 'f', key: 'first:f', text: '달력부터 볼게요.' } as EngramEvent)
  at('2026-12-20T03:05:09.000Z'); watch.observe({ type: 'chat:token', channel: lane, text: '금요일은 비어 있어요.' } as EngramEvent)
  expect(shownAt(lane)).toBe('2026-12-20T03:05:09.000Z')
  at('2026-12-20T03:05:12.000Z'); watch.observe({ type: 'chat:token', channel: lane, text: '', reset: true } as EngramEvent)
  at('2026-12-20T03:05:20.000Z'); watch.observe({ type: 'chat:token', channel: lane, text: '금요일 저녁이에요.' } as EngramEvent)
  expect(shownAt(lane)).toBe('2026-12-20T03:05:20.000Z')
})
