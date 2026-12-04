import { describe, expect, it } from 'vitest'
import { askKey } from '../src/repeat.js'

describe('askKey / sameAsk', () => {
  it('strips the asking and punctuation', () => {
    expect(askKey('포털 공지 확인해줘!')).toBe(askKey('포털 공지 좀 확인해 줘'))
    expect(askKey('check the deploy notice please')).toBe('deploy notice')
  })
})
