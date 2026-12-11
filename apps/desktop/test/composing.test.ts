import { expect, it } from 'vitest'
import { enterSends, keyIsComposing } from '../src/renderer/src/lib/composing.js'

const key = (over: Partial<{ key: string; shiftKey: boolean; repeat: boolean; isComposing: boolean; keyCode: number }> = {}) => ({
  key: over.key ?? 'Enter', shiftKey: over.shiftKey ?? false, repeat: over.repeat ?? false,
  nativeEvent: { isComposing: over.isComposing === true, key: over.key ?? 'Enter', keyCode: over.keyCode ?? 13 },
})

it('Enter sends a line, and composition, a held syllable, or a repeated press does not', () => {
  expect(enterSends(key())).toBe(true)
  expect(enterSends(key({ shiftKey: true }))).toBe(false)
  expect(enterSends(key({ repeat: true }))).toBe(false)
  expect(enterSends(key({ key: 'a' }))).toBe(false)
  expect(keyIsComposing({ isComposing: true })).toBe(true)
  expect(keyIsComposing({ key: 'Process' })).toBe(true)
  expect(keyIsComposing({ keyCode: 229 })).toBe(true)
  expect(keyIsComposing({ key: 'Enter', keyCode: 13 })).toBe(false)
  expect(enterSends(key({ isComposing: true }))).toBe(false)
  expect(enterSends(key({ keyCode: 229, key: 'Enter' }))).toBe(false)
  expect(enterSends(key({ key: 'Process', keyCode: 229 }))).toBe(false)
})
