import { describe, expect, it } from 'vitest'
import { createCometThreads } from '../src/renderer/src/lib/cometThreads.js'
import type { ChatTurnDto } from '../src/shared/types.js'

describe('startOver', () => {

  it('a transcript read begun before Start over does not bring the old turns back', () => {
    const store = createCometThreads('bot-1')
    const turns: ChatTurnDto[] = [{ role: 'user', text: 'old question' }, { role: 'assistant', text: 'old answer' }]
    store.load('bot-1', turns)
    const captured = store.thread('bot-1').doneSeen
    store.fresh('bot-1')
    store.load('bot-1', turns, captured)
    expect(store.thread('bot-1').messages).toEqual([])
    expect(store.thread('bot-1').loaded).toBe(true)
  })
})
