import { expect, it } from 'vitest'
import { latencyFails, latencyRows, latencyTable } from '../scripts/latency-table.mts'

const line = (at: string, tag: string, body: unknown): string => `2026-03-02T09:00:${at}Z [${tag}] ${typeof body === 'string' ? body : JSON.stringify(body)}`
const LOG = [
  line('00.000', 'chat-phase', { channel: 'bot-moss', phase: 'started' }),
  line('00.010', 'chat-phase', { channel: 'bot-moss', phase: 'runtime-starting', preparationMs: 10 }),
  line('00.020', 'engine-claude', 'opening a session for system:moss'),
  line('00.900', 'token-usage', { engine: 'claude', usage: { input_tokens: 2, service_tier: 'standard' } }),
  line('01.400', 'chat-phase', { channel: 'bot-moss', phase: 'first-token', ms: 1400 }),
  line('01.800', 'token-usage', { engine: 'claude', usage: { output_tokens: 80, output_tokens_details: { thinking_tokens: 31 } } }),
  line('02.000', 'token-usage', { engine: 'claude', usage: { input_tokens: 2, service_tier: 'standard' } }),
  line('02.500', 'chat-phase', { channel: 'bot-moss', phase: 'first-token', ms: 2500 }),
  line('03.000', 'chat-phase', { channel: 'bot-moss', phase: 'answer-delivered', ms: 3000 }),
  line('03.010', 'chat-phase', { channel: 'bot-moss', phase: 'released', ms: 3010 }),
  line('03.500', 'token-usage', { engine: 'claude', usage: { output_tokens: 40, output_tokens_details: { thinking_tokens: 900 } } }),
  line('10.000', 'chat-phase', { channel: 'bot-fern', phase: 'started' }),
  line('10.004', 'engine-claude', 'system:fern takes its warm session'),
  line('10.600', 'token-usage', { engine: 'codex', last: { reasoningOutputTokens: 0 } }),
  line('10.700', 'chat-phase', { channel: 'bot-fern', phase: 'first-token', ms: 700 }),
  line('10.900', 'chat-phase', { channel: 'bot-fern', phase: 'answer-delivered', ms: 900 }),
  'a line that is not a log line',
].join('\n')

it('reads one row per chat turn from a main log: first, done, thinking, rounds and how the session started', () => {
  expect(latencyRows(LOG).map(({ first, done, thinking, rounds, start, prepared }) => ({ first, done, thinking, rounds, start, prepared }))).toEqual([
    { first: 1400, done: 3000, thinking: 31, rounds: 2, start: 'cold', prepared: 10 },
    { first: 700, done: 900, thinking: 0, rounds: 1, start: 'warmed', prepared: undefined },
  ])
  expect(latencyTable(LOG).split('\n')[2]).toBe('| 1 | 1400 | 3000 | 31 | 2 | cold | 10 |')
})

const turns = (...firsts: number[]): string => firsts.flatMap((first, slot) => {
  const start = Date.parse('2026-03-02T09:00:20.000Z') + slot * 10_000, at = (ms: number) => new Date(start + ms).toISOString().slice(17, 23)
  return [
    line(at(0), 'chat-phase', { channel: 'bot-reed', phase: 'started' }),
    line(at(first), 'chat-phase', { channel: 'bot-reed', phase: 'first-token', ms: first }),
    line(at(first + 400), 'chat-phase', { channel: 'bot-reed', phase: 'answer-delivered', ms: first + 400 }),
  ]
}).join('\n')
const sent = (at: number): number => Date.parse('2026-03-02T09:00:20.000Z') - 5 + at * 10_000

it('passes words drawn as soon as the window has them, whatever the model took', () => {
  expect(latencyFails([{ id: 'weather', channel: 'bot-reed', sentAt: sent(0), firstMs: 840, doneMs: 11_600 }, { id: 'slow model', channel: 'bot-reed', sentAt: sent(1), firstMs: 5_300, doneMs: 9_000 }], turns(810, 5_250))).toEqual([])
})

it('fails words the window holds back until the turn ends, a first line past 6 s, a turn past 2 min, and an ask with nothing on screen', () => {
  expect(latencyFails([
    { id: 'held', channel: 'bot-reed', sentAt: sent(0), firstMs: 3_025, doneMs: 3_031 },
    { id: 'late', channel: 'bot-reed', sentAt: sent(1), firstMs: 6_400, doneMs: 7_000 },
    { id: 'endless', channel: 'bot-reed', sentAt: sent(2), firstMs: 900, doneMs: null },
    { id: 'blank', channel: 'bot-reed', sentAt: sent(3), firstMs: null, doneMs: null },
  ], turns(780, 6_300, 880, 900))).toEqual([
    'held: words reached the window at 785 ms but showed at 3025 ms',
    'late: first words on screen after 6400 ms (cap 6000)',
    'endless: not done within 120000 ms',
    'blank: no words on screen',
  ])
})

const missing = (id: string) => `${id}: the main log has no turn in this room started after the send with a first token before the first words, so held-back words cannot be ruled out`

it('fails every ask the main log cannot vouch for: an empty log, a missing first-token entry, or fewer logged turns than asks', () => {
  expect(latencyFails([], turns(800))).toEqual(['no ask was measured'])
  expect(latencyFails([{ id: 'quiet', channel: 'bot-reed', sentAt: sent(0), firstMs: 3_000, doneMs: 4_000 }], '')).toEqual([missing('quiet')])
  const noFirst = turns(800).split('\n').filter(one => !one.includes('first-token')).join('\n')
  expect(latencyFails([{ id: 'unlogged', channel: 'bot-reed', sentAt: sent(0), firstMs: 900, doneMs: 1_300 }], noFirst)).toEqual([missing('unlogged')])
  expect(latencyFails([{ id: 'logged', channel: 'bot-reed', sentAt: sent(0), firstMs: 850, doneMs: 1_200 }, { id: 'cut off', channel: 'bot-reed', sentAt: sent(1), firstMs: 900, doneMs: 1_400 }], turns(820))).toEqual([missing('cut off')])
})

it('pairs each ask with the turn started between its send and its first words, so an earlier turn or a dropped line never stands in for it', () => {
  const opener = line('05.000', 'chat-phase', { channel: 'bot-reed', phase: 'started' }) + '\n' + line('05.200', 'chat-phase', { channel: 'bot-reed', phase: 'first-token', ms: 200 })
  expect(latencyFails([{ id: 'slow', channel: 'bot-reed', sentAt: sent(0), firstMs: 1_950, doneMs: 4_000 }, { id: 'held', channel: 'bot-reed', sentAt: sent(1), firstMs: 1_900, doneMs: 5_000 }], [opener, turns(1_900, 800)].join('\n'))).toEqual(['held: words reached the window at 805 ms but showed at 1900 ms'])
  const dropped = turns(1_800, 1_500).split('\n').slice(3).join('\n')
  expect(latencyFails([{ id: 'dropped', channel: 'bot-reed', sentAt: sent(0), firstMs: 1_900, doneMs: 2_500 }, { id: 'next', channel: 'bot-reed', sentAt: sent(1), firstMs: 1_600, doneMs: 2_200 }], dropped)).toEqual([missing('dropped')])
})

it('takes only a finite, non-negative number as a logged time, so a damaged first-token entry never vouches for an ask', () => {
  const damaged = (ms: unknown) => [
    line('40.000', 'chat-phase', { channel: 'bot-pine', phase: 'started' }),
    line('40.300', 'chat-phase', { channel: 'bot-pine', phase: 'runtime-starting', preparationMs: ms }),
    line('40.600', 'chat-phase', { channel: 'bot-pine', phase: 'first-token', ms }),
    line('40.900', 'chat-phase', { channel: 'bot-pine', phase: 'answer-delivered', ms }),
  ].join('\n')
  const ask = { id: 'pine', channel: 'bot-pine', sentAt: Date.parse('2026-03-02T09:00:40.000Z') - 5, firstMs: 700, doneMs: 1_000 }
  for (const ms of [null, 'soon', '650', -1, true, {}, [], Number.POSITIVE_INFINITY]) {
    expect(latencyRows(damaged(ms)).map(({ first, done, prepared }) => ({ first, done, prepared }))).toEqual([{ first: undefined, done: undefined, prepared: undefined }])
    expect(latencyFails([ask], damaged(ms))).toEqual([missing('pine')])
  }
  const repaired = damaged('late') + '\n' + line('40.650', 'chat-phase', { channel: 'bot-pine', phase: 'first-token', ms: 650 })
  expect(latencyFails([ask], repaired)).toEqual([])
})

it('vouches for an ask only with a turn of its own room whose first token came before the words on screen', () => {
  const ask = { id: 'kettle', channel: 'bot-reed', sentAt: sent(0), firstMs: 1_200, doneMs: 2_000 }
  const elsewhere = turns(400).replaceAll('bot-reed', 'bot-cedar')
  expect(latencyFails([ask], elsewhere)).toEqual([missing('kettle')])
  const afterScreen = [line('20.000', 'chat-phase', { channel: 'bot-reed', phase: 'started' }), line('21.600', 'chat-phase', { channel: 'bot-reed', phase: 'first-token', ms: 1_100 })].join('\n')
  expect(latencyFails([ask], afterScreen)).toEqual([missing('kettle')])
  expect(latencyFails([ask], [elsewhere, turns(1_100)].join('\n'))).toEqual([])
})

it('times the held-back check on the log clock alone, so a slow setup before the model starts never counts as words held on screen', () => {
  const slowSetup = [
    line('20.000', 'chat-phase', { channel: 'bot-reed', phase: 'started' }),
    line('21.400', 'chat-phase', { channel: 'bot-reed', phase: 'runtime-starting', preparationMs: 1_400 }),
    line('21.700', 'chat-phase', { channel: 'bot-reed', phase: 'first-token', ms: 300 }),
  ].join('\n')
  expect(latencyFails([{ id: 'drawn', channel: 'bot-reed', sentAt: sent(0), firstMs: 1_760, doneMs: 2_400 }], slowSetup)).toEqual([])
  expect(latencyFails([{ id: 'kept', channel: 'bot-reed', sentAt: sent(0), firstMs: 2_900, doneMs: 3_100 }], slowSetup)).toEqual(['kept: words reached the window at 1705 ms but showed at 2900 ms'])
})
