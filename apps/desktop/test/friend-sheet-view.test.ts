import { expect, it } from 'vitest'
import { exchangeView, heard, type FriendExchange } from '../src/renderer/src/list/friendExchange.js'
import type { FriendSheetDto } from '../src/shared/types.js'

const settle = (messages: (FriendSheetDto | null)[]): FriendExchange => messages.reduce<FriendExchange>(heard, {})
const reply = { link: 'engram://friend/reply.abc', qr: 'data:image/png;base64,AA' }

it('the invite recipient ends on the added view whether the completion event comes before or after the reply returns', () => {
  const event = { added: 'Minho' }
  for (const order of [[event, reply], [reply, event]]) {
    const data = settle(order)
    expect(exchangeView(data)).toBe('added')
    expect(data.added).toBe('Minho')
  }
})

it('the invite maker ends on the added view whether the completion event comes before or after the accept call returns', () => {
  const event = { added: 'Sora' }
  for (const order of [[event, null], [null, event]]) expect(exchangeView(settle(order))).toBe('added')
})

it('without an active friend the sheet shows the reply to hand over, or the input', () => {
  expect(exchangeView(settle([]))).toBe('input')
  expect(exchangeView(settle([{ refused: true }]))).toBe('input')
  expect(exchangeView(settle([reply]))).toBe('reply')
  expect(settle([{ refused: true }, reply]).refused).toBe(false)
})
