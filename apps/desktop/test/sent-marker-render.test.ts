import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomJobs: async () => ({ jobs: [] }) } }))
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import type { RoomJobsDto } from '../src/shared/ipc-types-1.js'

const jobs = (state: 'running' | 'done' | 'partial' | 'failed', result?: string): RoomJobsDto => ({ jobs: [{ id: 'j1', parts: [{ id: 'm1', brief: '하카타역 근처 숙소', receiver: { id: 'scout', name: '숙소조사' }, state, ...(result ? { result } : {}) }] }] })
const status = (html: string): string => /data-testid="sent-status"[^>]*>.*?<span aria-live="polite">([^<]*)<\/span>/.exec(html)?.[1] ?? ''

const marker = (state: 'running' | 'done' | 'partial' | 'failed' | 'waiting' = 'running'): BotMessage => ({ role: 'assistant', text: '', at: '2026-12-11T00:00:02.000Z', key: 'sent:j1:scout', sent: { job: 'j1', parts: ['m1'], to: { id: 'scout', name: '숙소조사' }, state } })

describe('sent marker', () => {
  it('names who it was handed to and the live state, opens no room, and shows the receiver\'s step only while it runs', () => {
    const asked: BotMessage[] = [{ role: 'user', text: '숙소 조사해줘', at: '2026-12-11T00:00:00.000Z' }, { role: 'assistant', text: '맡길게요.', at: '2026-12-11T00:00:01.000Z' }]
    const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [...asked, marker()], busy: false, workLines: [], jobs: jobs('running'), partLines: { scout: ['search_web: 하카타 숙소'] } }))
    expect(html).toContain('<span class="sent-name">숙소조사</span>에게 맡겼어요')
    expect(status(html)).toBe('하고 있어요')
    expect(html).toContain('data-state="running"')
    expect(html.match(/data-testid="sent-line"/g)).toHaveLength(1)
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toMatch(/aria-label="[^"]*열기|<a |href=/)
    expect(html.indexOf('맡길게요.')).toBeLessThan(html.indexOf('data-testid="sent-marker"'))
    expect(html.replace(/<[^>]+>/g, ' ')).not.toMatch(/j1|m1|scout|파트|search_web|\brunning\b|\bfailed\b|하카타역 근처 숙소/)
    const done = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [{ role: 'user', text: '숙소 조사해줘' }, marker('done')], busy: false, workLines: [], jobs: jobs('done', '하카타 호텔은 역에서 5분이에요.'), partLines: { scout: ['search_web: 하카타 숙소'] } }))
    expect(status(done)).toBe('끝냈어요')
    expect(done).not.toContain('data-testid="sent-line"')
    expect(done).not.toContain('하카타 호텔은')
    const failed = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [{ role: 'user', text: '숙소 조사해줘' }, marker('failed')], busy: false, workLines: [], jobs: jobs('failed') }))
    expect(status(failed)).toBe('못 끝냈어요')
    expect(failed).not.toContain('실패')
    const short = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [{ role: 'user', text: '숙소 조사해줘' }, marker('running')], busy: false, workLines: [], jobs: jobs('partial', '하카타 호텔 하나만 찾았어요.') }))
    expect(status(short)).toBe('일부만 했어요')
    expect(short).not.toContain('완료')
  })

  it('draws a request from another bot as a closed log line on the bot side, never a bubble from the person, and a quiet line when nothing came back', () => {
    const brief: BotMessage = { role: 'user', text: '하카타역 근처 숙소', at: '2026-12-11T00:00:03.000Z', by: { id: 'lead', name: '서아' }, job: 'j1', part: 'm1', key: 'brief:j1:m1' }
    const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'scout', messages: [brief], busy: false, workLines: [], jobs: jobs('failed') }))
    expect(html.match(/data-testid="request-line"/g)).toHaveLength(1)
    expect(html).toContain('<span class="request-from">서아가 맡긴 일</span>')
    expect(html).not.toContain('bubble-msg')
    expect(html).not.toContain('by-bot')
    expect(html).not.toContain('하카타역 근처 숙소')
    expect(html.match(/data-testid="sent-quiet"/g)).toHaveLength(1)
    expect(html).toContain('결과를 가져오지 못했어요')
    expect(html.replace(/<[^>]+>/g, ' ')).not.toMatch(/j1|m1|scout/)
  })

  it('an ask from a friend\'s side is one closed log line in the asked bot\'s room with who asked and its state, never a bubble, and the friend\'s words stay folded', () => {
    const said: [string, string][] = [['answering', '답하고 있어요'], ['waiting', '확인을 기다려요'], ['answered', '답했어요'], ['declined', '거절했어요'], ['unanswered', '답하지 못했어요']]
    for (const [state, label] of said) {
      const heard: BotMessage = { role: 'assistant', text: '', progress: true, at: '2026-12-18T00:00:00.000Z', key: 'heard:f1:e1', heard: { from: '연우', question: '다음 주 화요일 공방 대관 돼요?', state: state as 'answering', ...state === 'answered' ? { answer: '화요일 오후는 비어 있어요.' } : {} } }
      const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [{ role: 'user', text: '내일 일정 알려줘', at: '2026-12-17T23:59:00.000Z' }, { role: 'assistant', text: '내일은 비어 있어요.', at: '2026-12-17T23:59:01.000Z' }, heard], busy: false, workLines: [], jobs: { jobs: [] }, partLines: {} }))
      expect(html.match(/data-testid="request-line"/g), state).toHaveLength(1)
      expect(html.match(/class="bubble-msg (user|assistant)/g), state).toHaveLength(2)
      expect(html).toContain(`data-heard="${state}"`)
      expect(html).toContain('<span class="request-from">연우 님이 물어본 것</span>')
      expect(/data-testid="heard-state"[^>]*>([^<]*)</.exec(html)?.[1], state).toBe(label)
      expect(html).toContain('aria-expanded="false"')
      expect(html).not.toContain('data-testid="heard-brief"')
      expect(html.replace(/<[^>]+>/g, ' ')).not.toMatch(/공방 대관|화요일 오후|heard:f1|\banswering\b|\bdeclined\b/)
      expect(html.indexOf('내일은 비어 있어요.')).toBeLessThan(html.indexOf('data-testid="request-line"'))
    }
  })
})
