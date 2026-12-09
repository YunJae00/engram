import { expect, it } from 'vitest'
import { MockEngine } from '../src/engine/mock.js'

it('a canned answer can show what the steps so far returned', async () => {
  const engine = new MockEngine({ 'BOT-ANSWER': '{{done}}' })
  let text = ''
  for await (const event of engine.run({ prompt: 'Task: 대패 날 갈기\n\nDone so far:\nfriend({}) → {"list":[]}\n\nJOB: BOT-ANSWER\nThe work is over.', workdir: '.' } as never)) if (event.type === 'result') text = event.text
  expect(text).toBe('friend({}) → {"list":[]}')
})

it('the big tier can be given its own canned reply, and falls back to the shared one', async () => {
  const engine = new MockEngine({ 'BOT-STEP': '{"tool":"build"}', 'BOT-STEP.big': '{"tool":"render_file"}', 'BOT-ANSWER': '대패' }, { gapMs: 0 })
  const said = async (kind: string, tier?: string) => {
    let text = ''
    for await (const event of engine.run({ prompt: `Task: 대패 손질법 문서로\n\nJOB: ${kind}\n`, workdir: '.', ...(tier ? { tier } : {}) } as never)) if (event.type === 'result') text = event.text
    return text
  }
  expect(await said('BOT-STEP', 'small')).toBe('{"tool":"build"}')
  expect(await said('BOT-STEP', 'big')).toBe('{"tool":"render_file"}')
  expect(await said('BOT-ANSWER', 'big')).toBe('대패')
})
