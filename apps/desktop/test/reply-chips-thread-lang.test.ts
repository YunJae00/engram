import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'

(globalThis as { window?: unknown }).window ??= { engram: {} }
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import { drawnBubbles } from '../src/renderer/src/markdown.js'

const shown = (messages: BotMessage[]) => renderToStaticMarkup(createElement(BotMessages, { messages, busy: false, status: '', workLines: [], keptWork: [] }))

it('an answer offers no reply chips, in a Korean thread or an English one', () => {
  const korean = shown([
    { role: 'user', text: '봇 세 개 만들어서 앱 테스트하게 해줘' },
    { role: 'assistant', text: 'Please sign in or complete the check in the open page, then tell me when it is done.' },
  ] as BotMessage[])
  const english = shown([
    { role: 'user', text: 'Which one should I pick?' },
    { role: 'assistant', text: 'Would you like A or B?' },
  ] as BotMessage[])
  for (const html of [korean, english]) expect(html).toContain('bubble-msg assistant')
  for (const [text, lang] of [['Please sign in or complete the check in the open page, then tell me when it is done.', 'ko'], ['Would you like A or B?', 'en']] as const) expect(drawnBubbles({ text }, lang)).toEqual([text])
})
