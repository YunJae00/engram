import { expect, it, vi } from 'vitest'
import { createBotThreads } from '../src/renderer/src/lib/botThreads.js'

it('shows each stream\'s first token at once, batches the rest, and delivers completion immediately without dropping tokens', () => {
  vi.useFakeTimers()
  try {
    const store = createBotThreads('one')
    for (const id of ['one', 'two', 'three']) store.begin(id, 'Read')
    const listener = vi.fn()
    store.subscribe(listener)
    for (const id of ['one', 'two', 'three']) store.handleEvent({ type: 'chat:token', channel: `bot-${id}`, text: 'x' })
    expect(listener).toHaveBeenCalledTimes(3)
    for (let i = 1; i < 100; i++) for (const id of ['one', 'two', 'three']) store.handleEvent({ type: 'chat:token', channel: `bot-${id}`, text: 'x' })
    expect(listener).toHaveBeenCalledTimes(3)
    vi.advanceTimersByTime(80)
    expect(listener).toHaveBeenCalledTimes(4)
    for (const id of ['one', 'two', 'three']) expect(store.thread(id).messages.at(-1)?.text).toBe('x'.repeat(100))
    store.handleEvent({ type: 'chat:token', channel: 'bot-one', text: 'tail' })
    store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Complete' })
    expect(listener).toHaveBeenCalledTimes(5)
    expect(store.thread('one').messages.at(-1)?.text).toBe('Complete')
    vi.advanceTimersByTime(80)
    expect(listener).toHaveBeenCalledTimes(5)
  } finally { vi.useRealTimers() }
})

it('shows the first words after a tool step at once too, and a blank first token does not use up the immediate show', () => {
  vi.useFakeTimers()
  try {
    const store = createBotThreads('kiln')
    store.begin('kiln', '가마 예약 확인해줘')
    const listener = vi.fn()
    store.subscribe(listener)
    store.handleEvent({ type: 'chat:token', channel: 'bot-kiln', text: '\n' })
    store.handleEvent({ type: 'chat:token', channel: 'bot-kiln', text: '예약표' })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(store.thread('kiln').messages.at(-1)?.text).toBe('\n예약표')
    store.handleEvent({ type: 'chat:token', channel: 'bot-kiln', text: ' 볼게요.' })
    expect(listener).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(80)
    store.handleEvent({ type: 'chat:first', channel: 'bot-kiln', id: 'f', key: 'first:f', text: '예약표 볼게요.' })
    const seen = listener.mock.calls.length
    store.handleEvent({ type: 'chat:token', channel: 'bot-kiln', text: '토요일' })
    expect(listener).toHaveBeenCalledTimes(seen + 1)
    expect(store.thread('kiln').messages.at(-1)?.text).toBe('토요일')
  } finally { vi.useRealTimers() }
})
