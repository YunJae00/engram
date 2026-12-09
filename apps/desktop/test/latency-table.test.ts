import { expect, it } from 'vitest'
import { latencyRows, latencyTable } from '../scripts/latency-table.mts'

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
