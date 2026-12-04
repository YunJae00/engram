import { expect, test } from 'vitest'
import { isUntitledBotName } from 'core'
import { en } from '../src/renderer/src/i18n'
import { ko } from '../src/renderer/src/i18n-ko'

test('every language\'s + name is one the first message can rename', () => {
  expect(isUntitledBotName(en['bots.untitled'])).toBe(true)
  expect(isUntitledBotName(ko['bots.untitled'])).toBe(true)
})
