import { expect, it } from 'vitest'
import { MockEngine } from '../src/engine/mock.js'

it('a canned answer can show what the steps so far returned', async () => {
  const engine = new MockEngine({ 'BOT-ANSWER': '{{done}}' })
  let text = ''
  for await (const event of engine.run({ prompt: 'Task: 대패 날 갈기\n\nDone so far:\nfriend({}) → {"list":[]}\n\nJOB: BOT-ANSWER\nThe work is over.', workdir: '.' } as never)) if (event.type === 'result') text = event.text
  expect(text).toBe('friend({}) → {"list":[]}')
})
