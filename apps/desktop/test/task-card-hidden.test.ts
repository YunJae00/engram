import { expect, it } from 'vitest'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import { questionShown } from '../src/renderer/src/components/Choices.js'

const asked: BotMessage = { role: 'assistant', text: '몇 층 회의실로 잡을까요?' }
const reply: BotMessage = { role: 'user', text: '7층' }

it('the bot\'s latest settled message counts as shown before the answer and while the person\'s answer to it is being sent', () => {
  expect(questionShown([asked])).toBe(asked.text)
  expect(questionShown([asked, reply])).toBe(asked.text)
  expect(questionShown([asked, reply, { role: 'user', text: '창가 쪽으로' }])).toBe(asked.text)
})

it('a reply still being written after the answer keeps the answered question shown, so the job never shows it again as a second card', () => {
  expect(questionShown([asked, reply, { role: 'assistant', text: '', streaming: true }])).toBe(asked.text)
  expect(questionShown([asked, reply, { role: 'assistant', text: '7층', streaming: true }])).toBe(asked.text)
})

it('only the latest settled bot message counts, so the same question asked again later is never taken as already shown', () => {
  const moved: BotMessage[] = [asked, reply, { role: 'assistant', text: '7층 잡았어요.' }]
  expect(questionShown(moved)).toBe('7층 잡았어요.')
  expect(questionShown([...moved, { role: 'user', text: '다시 바꿀래' }])).toBe('7층 잡았어요.')
})

it('nothing counts as shown before the bot has settled any message', () => {
  expect(questionShown([])).toBeUndefined()
  expect(questionShown([reply])).toBeUndefined()
  expect(questionShown([reply, { role: 'assistant', text: '몇 층', streaming: true }])).toBeUndefined()
})
