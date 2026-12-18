import { expect, it } from 'vitest'
import { MockEngine } from '../src/engine/mock.js'
import type { Engine } from '../src/engine/types.js'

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

it('a scripted turn streams text before a tool, resets at the tool, and answers only with the text after the last tool', async () => {
  const engine = new MockEngine({ script: JSON.stringify({ lead: [{ say: '서랍장 치수 볼게요.' }, { tool: 'look' }, { say: '서랍장은 폭 80cm예요.' }] }) })
  const seen: string[] = []
  const look = { name: 'look', description: '', argsSchema: {}, run: async () => { seen.push('run'); return 'ok' } }
  const result = await (engine as Engine).runTools!({ system: '', prompt: '', tools: [look], onToken: (text: string) => seen.push(`token:${text}`), onReset: (tool?: string) => seen.push(`reset:${tool}`) } as never)
  expect(seen).toEqual(['token:서랍장 치수 볼게요.', 'reset:look', 'run', 'token:서랍장은 폭 80cm예요.'])
  expect(result.answer).toBe('서랍장은 폭 80cm예요.')
})

it('a scripted turn that ends with a tool answers nothing, and a detached tool is left running when the turn ends', async () => {
  let release: () => void = () => undefined
  const engine = new MockEngine({ script: JSON.stringify({ lead: [{ say: '서랍장 치수 볼게요.' }, { tool: 'look', detach: true }] }) })
  const look = { name: 'look', description: '', argsSchema: {}, run: () => new Promise<string>(resolve => { release = () => resolve('ok') }) }
  const result = await (engine as Engine).runTools!({ system: '', prompt: '', tools: [look] } as never)
  expect(result.answer).toBe('')
  release()
})

it('a bot\'s scripted turns play for its own step whether or not it has a role after its name', async () => {
  const engine = new MockEngine({ script: JSON.stringify({ turns: { 소담: [[{ say: '수요일은 쉬어요.' }]], 이랑: [[{ say: '목요일에 열어요.' }]] } }) }) as Engine
  const step = (system: string) => engine.runTools!({ system, prompt: '언제 쉬어요?', tools: [], workdir: '.' } as never)
  expect((await step('You are 소담. Talk with your owner\'s friend.')).answer).toBe('수요일은 쉬어요.')
  expect((await step('You are 이랑, 꽃집 담당. Talk with your owner\'s friend.')).answer).toBe('목요일에 열어요.')
})
