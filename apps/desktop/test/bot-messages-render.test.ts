import { describe, expect, it } from 'vitest'
import { sameTurn, type TurnKeys } from '../src/renderer/src/lib/sameTurn.js'

const m = { role: 'assistant', text: 'hello' }
const base = (): TurnKeys => ({ message: m, kind: 'card', activity: null, live: false, divider: null, lang: 'en', anchor: '--copy-a-0', retry: false, skipFiles: '' })

describe('MessageTurn comparator', () => {
  it('sameTurn ignores callback identity and compares the message by reference', () => {
    const a = { ...base(), onRetry: () => {} }
    const b = { ...base(), onRetry: () => {}, extra: 1 }
    expect(sameTurn(a, b)).toBe(true)
    expect(sameTurn(base(), { ...base(), message: { role: 'assistant', text: 'hello' } })).toBe(false)
  })

  it('sameTurn compares the drawn kind, the live step line, live, divider, lang, anchor and the time stamp', () => {
    const changes: Partial<TurnKeys>[] = [
      { live: true }, { divider: 'Today' }, { lang: 'ko' }, { anchor: '--copy-a-1' }, { skipFiles: 'a.pptx' }, { kind: 'narration' }, { activity: '메일 읽는 중' }, { time: '오전 9:00' }, { wait: 'queued' }, { wait: 'unresolved' },
    ]
    for (const change of changes) expect(sameTurn(base(), { ...base(), ...change })).toBe(false)
    expect(sameTurn({ ...base(), divider: 'Today' }, { ...base(), divider: 'Yesterday' })).toBe(false)
    expect(sameTurn({ ...base(), divider: 'Today' }, { ...base(), divider: 'Today' })).toBe(true)
    expect(sameTurn({ ...base(), time: '오전 9:00' }, { ...base(), time: null })).toBe(false)
    expect(sameTurn({ ...base(), time: '오전 9:00', stamp: true }, { ...base(), time: '오전 9:00', stamp: false })).toBe(false)
    expect(sameTurn({ ...base(), time: '오전 9:00', stamp: true }, { ...base(), time: '오전 9:00', stamp: true })).toBe(true)
  })
})

describe('a message waiting its turn', () => {
  it('redraws when its caption changes and when the wait is over', () => {
    expect(sameTurn({ ...base(), wait: 'queued' }, { ...base(), wait: 'queued' })).toBe(true)
    expect(sameTurn({ ...base(), wait: 'queued' }, { ...base(), wait: 'unresolved' })).toBe(false)
    expect(sameTurn({ ...base(), wait: 'queued' }, base())).toBe(false)
  })
})
