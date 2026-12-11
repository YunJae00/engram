import { expect, it } from 'vitest'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import { questionShown } from '../src/renderer/src/components/Choices.js'

const asked: BotMessage = { role: 'assistant', text: '몇 층 회의실로 잡을까요?' }
const reply: BotMessage = { role: 'user', text: '7층' }

it('the bot\'s latest message counts as shown before the answer and while the person\'s answer to it is being sent', () => {
  expect(questionShown([asked], false)).toBe(asked.text)
  expect(questionShown([asked, reply], true)).toBe(asked.text)
  expect(questionShown([asked, reply, { role: 'user', text: '창가 쪽으로' }], true)).toBe(asked.text)
})

it('only the latest bot message counts, so the same question asked again later is never taken as already shown', () => {
  const moved: BotMessage[] = [asked, reply, { role: 'assistant', text: '7층 잡았어요.' }]
  expect(questionShown(moved, false)).toBe('7층 잡았어요.')
  expect(questionShown([...moved, { role: 'user', text: '다시 바꿀래' }], true)).toBe('7층 잡았어요.')
})

it('nothing counts as shown while the bot is still writing or working with its own message last', () => {
  expect(questionShown([], false)).toBeUndefined()
  expect(questionShown([reply], true)).toBeUndefined()
  expect(questionShown([asked, reply, { role: 'assistant', text: '7층', streaming: true }], true)).toBeUndefined()
  expect(questionShown([asked], true)).toBeUndefined()
})
