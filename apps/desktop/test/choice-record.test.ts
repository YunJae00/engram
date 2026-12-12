import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')
const { openChoiceAt } = await import('../src/renderer/src/components/Choices.js')

type Messages = Parameters<typeof BotMessages>[0]['messages']
const draw = (messages: Messages, busy = false) => renderToStaticMarkup(createElement(BotMessages, { messages, self: { id: 'bot-1', name: '나래' }, busy, workLines: [] }))
const asked = { role: 'assistant' as const, text: '어느 색으로 칠할까요?', options: ['하늘색', '연두색'] }
const records = (html: string) => html.split('data-testid="choice-record"').length - 1

it('a question\'s options show exactly once at every moment: on its card while open, in the thread once the card is gone, whatever ended it', () => {
  const threads: { messages: Messages; busy: boolean }[] = [
    { messages: [asked], busy: false },
    { messages: [asked], busy: true },
    { messages: [asked, { role: 'user', text: '하늘색' }], busy: true },
    { messages: [asked, { role: 'user', text: '하늘색' }, { role: 'assistant', text: '하늘색으로 칠했어요.' }], busy: false },
    { messages: [asked, { role: 'assistant', text: '작업실 불은 꺼 뒀어요.' }], busy: false },
    { messages: [asked, { role: 'assistant', text: '', streaming: true }], busy: true },
    { messages: [asked, { role: 'assistant', text: '벽지 견본이 도착했어요.', error: true }], busy: false },
  ]
  for (const { messages, busy } of threads) {
    const html = draw(messages, busy)
    const carded = openChoiceAt(messages, busy) >= 0 ? 1 : 0
    expect(records(html) + carded).toBe(1)
    if (!carded) expect(html).toContain('하늘색\n연두색')
  }
})
