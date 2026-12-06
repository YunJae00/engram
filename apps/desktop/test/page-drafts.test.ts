import { describe, expect, it, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { pressKey, pressOn, typeText } from '../src/main/page-actions.js'
import { inspectControl } from '../src/main/page-target.js'

const COMMENT = '사진 잘 봤어요, 다음 모임 때 꼭 갈게요!'
const ROLES = ['getByRole', 'getByLabel', 'getByPlaceholder', 'getByTitle', 'getByAltText', 'getByText', 'locator']

function focusedField(overrides = {}) {
  const control = { words: '댓글', editable: true, multiline: true, field: true, secret: false, posts: true, submits: false, ...overrides }
  const hand = { contentFrame: async () => null, evaluate: vi.fn(async (fn: unknown) => fn === inspectControl ? control : true), press: vi.fn(async () => {}) }
  const active = { asElement: () => hand, dispose: vi.fn(async () => {}) }
  const page = { evaluate: async () => 'signature', url: () => 'https://club.test/post/7', mainFrame: () => ({ evaluateHandle: async () => active }), waitForLoadState: async () => {}, waitForTimeout: async () => {} } as unknown as Page
  return { page, hand }
}

function control(words: string, over = {}) {
  const hand = { filter: () => hand, first: () => hand, count: async () => 1, evaluate: async () => ({ words, field: false, submits: true, ...over }), click: vi.fn(), fill: vi.fn(async () => {}), press: vi.fn(async () => {}), scrollIntoViewIfNeeded: async () => {}, boundingBox: async () => null }
  const page = { url: () => 'https://club.test/post/7', evaluate: async () => 'signature', frames: () => [], mainFrame: () => null, waitForLoadState: async () => {}, waitForTimeout: async () => {}, ...Object.fromEntries(ROLES.map(name => [name, () => hand])) } as unknown as Page
  return { page, hand }
}

describe('a comment typed on a page for other people is left written, and the page asks as today for text typed for the program', () => {
  it('Enter in the comment box while the comment is held: no key, no card, left for the person', async () => {
    const { page, hand } = focusedField()
    const ask = vi.fn(async () => 'approve' as const)
    expect(await pressKey(page, 'Enter', undefined, ask, () => true)).toMatchObject({ ok: false, left: true })
    expect(ask).not.toHaveBeenCalled()
    expect(hand.press).not.toHaveBeenCalled()
  })

  it('the form\'s submit button while the comment is held is not pressed and no standing approval is used or made; without the hold it asks as today', async () => {
    const held = control('올리기')
    const ask = vi.fn(async () => 'always' as const)
    expect(await pressOn(held.page, '올리기', undefined, ask, () => true)).toEqual({ ok: false, refused: '올리기', left: true })
    expect(ask).not.toHaveBeenCalled()
    expect(held.hand.click).not.toHaveBeenCalled()
    const open = control('올리기')
    expect(await pressOn(open.page, '올리기', undefined, ask, () => false)).toMatchObject({ ok: true, committed: true })
    expect(ask).toHaveBeenCalledOnce()
  })

  it('typing a comment with Enter for people fills the box and presses no Enter; a search typed for the program, or a stored step with no reader, presses Enter as before', async () => {
    const box = control('댓글', { field: true, submits: false, posts: false })
    expect(await typeText(box.page, '댓글', COMMENT, true, undefined, 'people')).toMatchObject({ ok: true, left: true })
    expect(box.hand.fill).toHaveBeenCalledWith(COMMENT, expect.any(Object))
    expect(box.hand.press).not.toHaveBeenCalled()
    const search = control('검색', { field: true, submits: false, posts: false })
    expect(await typeText(search.page, '검색', '모임 사진', true, undefined, 'app')).toMatchObject({ ok: true })
    expect(await typeText(search.page, '검색', '모임 사진', true)).toMatchObject({ ok: true })
    expect(search.hand.press).toHaveBeenCalledTimes(2)
  })
})
