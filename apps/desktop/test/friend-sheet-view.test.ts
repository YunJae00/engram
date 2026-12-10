import { expect, it } from 'vitest'
import { INVITE_REASONS } from 'core'
import { elided, exchangeView, heard, refusalKey, type FriendExchange } from '../src/renderer/src/list/friendExchange.js'
import { tIn } from '../src/renderer/src/i18n.js'
import type { FriendSheetDto } from '../src/shared/types.js'

const settle = (messages: (FriendSheetDto | null)[]): FriendExchange => messages.reduce<FriendExchange>(heard, {})
const reply = { code: 'OP0abc0', link: 'openus://friend/OP0abc0', qr: 'data:image/png;base64,AA', expires: '2027-01-01T00:00:00.000Z' }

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
  expect(exchangeView(settle([{ refused: 'damaged' }]))).toBe('input')
  expect(exchangeView(settle([reply]))).toBe('reply')
  expect(settle([{ refused: 'damaged' }, reply]).refused).toBeUndefined()
})

it('each reason a pasted invite is refused for reaches the sheet as its own line in both languages', () => {
  const lines = INVITE_REASONS.map(reason => {
    const shown = settle([{ refused: reason }]).refused!
    expect(shown).toBe(reason)
    return refusalKey(shown)
  })
  for (const lang of ['ko', 'en'] as const) {
    const said = lines.map(key => tIn(lang, key))
    expect(said.every(line => line && !line.includes('friendSheet'))).toBe(true)
    expect(new Set(said).size).toBe(INVITE_REASONS.length)
  }
  expect(lines.slice(0, 5)).toEqual(['friendSheet.refused.expired', 'friendSheet.refused.damaged', 'friendSheet.refused.own', 'friendSheet.refused.used', 'friendSheet.refused.unknown_reply'])
})


it('a reply that has run out gives the paste field back so a fresh invite can be taken in the same sheet', () => {
  const data = settle([reply])
  expect(exchangeView(data, true)).toBe('input')
  expect(exchangeView(settle([reply, { refused: 'expired' }]), true)).toBe('input')
  expect(exchangeView({ ...data, added: 'Jun' }, true)).toBe('added')
})

it('a long code is shown with its middle left out and a short one whole', () => {
  const code = `OP0${'7'.repeat(140)}0`
  expect(elided(code)).toMatch(/^OP0.{4}….{4}$/)
  expect(elided('OP0abc0')).toBe('OP0abc0')
})
