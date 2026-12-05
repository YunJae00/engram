import { describe, expect, it } from 'vitest'
import { activitySnapshot, botActivity } from '../src/renderer/src/lib/botActivity.js'
import { botChannel, createBotThreads } from '../src/renderer/src/lib/botThreads.js'

describe('bot activity', () => {
  it('keeps independent running, waiting, failed and ready states', () => {
    const store = createBotThreads(null)
    for (const id of ['a', 'b', 'c']) store.begin(id, 'Work')
    store.fail('c', 'Connection failed')
    expect(botActivity(store.thread('a'))).toBe('running')
    expect(botActivity(store.thread('b'), false, true)).toBe('waiting')
    expect(botActivity(store.thread('c'))).toBe('error')
    expect(botActivity(undefined)).toBe('ready')
  })

  it('clears attention on retry and restores neutral state on completion or stop', () => {
    const store = createBotThreads(null)
    store.begin('a', 'Work')
    store.fail('a', 'Offline')
    store.begin('a', 'Retry')
    expect(botActivity(store.thread('a'))).toBe('running')
    store.handleEvent({ type: 'chat:done', channel: botChannel('a'), text: 'Done' })
    expect(botActivity(store.thread('a'), false, true)).toBe('ready')
    store.begin('a', 'Again')
    store.stop('a', 'Stopped')
    expect(botActivity(store.thread('a'), true, true)).toBe('ready')
  })

  it('recognizes a running channel before its transcript loads', () => {
    expect(botActivity(undefined, true)).toBe('running')
    expect(botActivity(undefined, true, true)).toBe('waiting')
    expect(botActivity(undefined, false, true)).toBe('ready')
  })

  it('does not publish a different activity snapshot for tokens, drafts or work lines', () => {
    const store = createBotThreads(null)
    store.begin('a', 'Work')
    const initial = activitySnapshot(store.getSnapshot().threads)
    store.handleEvent({ type: 'chat:token', channel: botChannel('a'), text: 'Hello' })
    store.handleEvent({ type: 'bot:step', channel: botChannel('a'), line: 'Reading' })
    store.setDraft('a', 'Next question')
    expect(activitySnapshot(store.getSnapshot().threads)).toBe(initial)
    store.handleEvent({ type: 'chat:done', channel: botChannel('a'), text: 'Done' })
    expect(activitySnapshot(store.getSnapshot().threads)).not.toBe(initial)
  })
})
