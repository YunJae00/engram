import { expect, it } from 'vitest'
import { cloudErrorKind, signInMessage, threadKorean, usageLimitMessage } from '../src/main/usage-limit.js'

it('says in the thread language when Claude can pick the work up again', () => {
  const now = new Date(2026, 10, 14, 13, 0).getTime()
  const three = new Date(2026, 10, 14, 15, 0).getTime()
  expect(usageLimitMessage(true, three, now)).toBe('AI 사용 한도에 도달했어요. 오후 3시쯤 다시 이어서 할 수 있어요.')
  expect(usageLimitMessage(false, three, now)).toBe('AI usage limit reached. I can pick this up again around 3 PM.')
  expect(usageLimitMessage(true, new Date(2026, 10, 14, 9, 30).getTime() + 86_400_000, now)).toContain('오전 9시 30분쯤')
  expect(usageLimitMessage(true, undefined, now)).toContain('잠시 후에')
  expect(usageLimitMessage(false, now - 1, now)).toContain('in a while')
  expect(usageLimitMessage(false, undefined, now)).not.toMatch(/ChatGPT|Codex/)
})

it('takes the failure cause from a structured field regardless of its message', () => {
  expect(cloudErrorKind({ status: 429, message: 'all good' })).toBe('quota')
  expect(cloudErrorKind({ status: 401, message: 'rate limited' })).toBe('auth')
  expect(cloudErrorKind(new Error('rate limited'))).toBe('unknown')
})

it('keeps the thread language when the latest reply has no letters', () => {
  expect(threadKorean('2', [{ text: '보고서 만들어 줘' }])).toBe(true)
  expect(threadKorean('2', [{ text: 'make the report' }])).toBe(false)
  expect(threadKorean('ok', [{ text: '보고서 만들어 줘' }])).toBe(false)
  expect(threadKorean('응', [])).toBe(true)
})

it('with no AI connected, the reply is the one sign-in line in the thread language, stored as the turn, not an English error', async () => {
  expect(signInMessage(true).replaceAll('AI', '')).toMatch(/^[^A-Za-z]+$/)
  expect(signInMessage(false)).toContain('Sign in')
  const { readFile } = await import('node:fs/promises')
  const ipc = await readFile('apps/desktop/src/main/ipc.ts', 'utf8')
  const handler = ipc.slice(ipc.indexOf('async function handleChatSend('), ipc.indexOf('const steer = bot?.primary'))
  expect(handler).not.toContain('is not connected')
  expect(handler).toContain(': signInMessage(korean)')
  expect(handler.indexOf('await recordAsk()')).toBeLessThan(handler.indexOf('signInMessage('))
})
