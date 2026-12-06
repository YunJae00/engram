import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { BotDto } from '../src/shared/types.js'
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import { botChannel, createBotThreads } from '../src/renderer/src/lib/botThreads.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: {}, apiErrorText: (text: string) => text }))

const daon = { id: 'd', name: '다온' }, gyeol = { id: 'h', name: '한결' }

describe('called-in rows in the renderer', () => {
  it('streams each speaker into its own row while the room stays idle, and keeps the room\'s own stream apart', () => {
    const threads = createBotThreads('room')
    threads.load('room', [{ role: 'user', text: '@다온 @한결 꽃이랑 배송 알려줘', at: '1' }])
    const channel = botChannel('room')
    threads.handleEvent({ type: 'chat:token', channel, by: daon, text: '장미는 ' })
    threads.handleEvent({ type: 'chat:token', channel, by: gyeol, text: '배송은 ' })
    threads.handleEvent({ type: 'chat:token', channel, by: daon, text: '9천 원이에요.' })
    expect(threads.thread('room').busy).toBe(false)
    expect(threads.thread('room').messages.slice(1).map(m => [m.by?.name, m.text, m.streaming])).toEqual([['다온', '장미는 9천 원이에요.', true], ['한결', '배송은 ', true]])
    threads.handleEvent({ type: 'chat:done', channel, by: gyeol, text: '배송은 내일이에요.' })
    threads.handleEvent({ type: 'chat:error', channel, by: daon, message: 'quota' })
    expect(threads.thread('room').messages.slice(1).map(m => [m.by?.name, m.text, !!m.streaming, !!m.error])).toEqual([['한결', '배송은 내일이에요.', false, false], ['다온', 'quota', false, true]])
  })

  it('a speaker whose answer was stopped loses its streamed row, and a room stop leaves other speakers\' rows alone', () => {
    const threads = createBotThreads('room')
    threads.load('room', [{ role: 'user', text: '@다온 @한결 리본 색이랑 픽업 시간 알려줘', at: '1' }])
    const channel = botChannel('room')
    threads.handleEvent({ type: 'chat:token', channel, by: daon, text: '리본은 연보라가 ' })
    threads.handleEvent({ type: 'chat:token', channel, by: gyeol, text: '픽업은 ' })
    threads.handleEvent({ type: 'chat:done', channel, by: daon, text: '' })
    expect(threads.thread('room').messages.slice(1).map(m => m.by?.name)).toEqual(['한결'])
    threads.stop('room', '멈췄어요.')
    expect(threads.thread('room').messages.slice(1).map(m => [m.by?.name, m.text])).toEqual([['한결', '픽업은 ']])
  })

  it('shows the speaker\'s live name and falls back to the stored one when the bot is gone', () => {
    const messages = [{ role: 'user' as const, text: '@다온 시세?' }, { role: 'assistant' as const, text: '장미는 9천 원이에요.', by: daon }, { role: 'assistant' as const, text: '저도 확인했어요.' }]
    const props = { messages, busy: false, status: '', workLines: [], keptWork: [] }
    const renamed = renderToStaticMarkup(createElement(BotMessages, { ...props, bots: [{ id: 'd', name: '다온비' } as BotDto] }))
    expect(renamed).toContain('<span>다온비</span>')
    expect(renamed.match(/data-testid="bubble-speaker"/g)).toHaveLength(1)
    expect(renderToStaticMarkup(createElement(BotMessages, { ...props, bots: [] }))).toContain('<span>다온</span>')
  })
})
