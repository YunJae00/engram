import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomJobs: async () => ({ jobs: [] }) } }))
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import type { RoomJobsDto } from '../src/shared/ipc-types-1.js'

const jobs = (state: 'running' | 'done' | 'partial' | 'failed' | 'stopped', result?: string): RoomJobsDto => ({ jobs: [{ id: 'j1', parts: [{ id: 'm1', receiver: { id: 'scout', name: '숙소조사' }, state, ...(result ? { result } : {}) }] }] })

const marker = (state: 'running' | 'done' | 'partial' | 'failed' | 'waiting' | 'stopped' = 'running'): BotMessage => ({ role: 'assistant', text: '', at: '2026-12-11T00:00:02.000Z', key: 'sent:j1:scout', sent: { job: 'j1', parts: ['m1'], to: { id: 'scout', name: '숙소조사' }, state } })

describe('sent marker', () => {
  it('names the room it opens and the live state, with no id in the text', () => {
    const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [{ role: 'user', text: '숙소 조사해줘', at: '2026-12-11T00:00:00.000Z' }, { role: 'assistant', text: '맡길게.', at: '2026-12-11T00:00:01.000Z' }, marker()], busy: false, workLines: [], jobs: jobs('running'), onOpen: () => undefined }))
    expect(html).toContain('aria-label="숙소조사 대화 열기, 진행 중"')
    expect(html).toContain('메시지 보냄')
    expect(html).toContain('data-state="running"')
    expect(html.replace(/<[^>]+>/g, ' ')).not.toMatch(/j1|m1|scout|파트|\brunning\b|\bfailed\b/)
    const done = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [{ role: 'user', text: '숙소 조사해줘' }, marker('done')], busy: false, workLines: [], jobs: jobs('done', 'back:j1:m1'), onOpen: () => undefined }))
    expect(done).toContain('aria-label="숙소조사 대화 열기, 완료"')
    const failed = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [{ role: 'user', text: '숙소 조사해줘' }, marker('failed')], busy: false, workLines: [], jobs: jobs('failed'), onOpen: () => undefined }))
    expect(failed).toContain('aria-label="숙소조사 대화 열기, 실패"')
    const stopped = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [{ role: 'user', text: '수원 전시 찾아줘' }, marker('failed')], busy: false, workLines: [], jobs: jobs('stopped'), onOpen: () => undefined }))
    expect(stopped).toContain('aria-label="숙소조사 대화 열기, 멈춤"')
    expect(stopped).not.toContain('>실패<')
    const short = renderToStaticMarkup(createElement(BotMessages, { scope: 'lead', messages: [{ role: 'user', text: '숙소 조사해줘' }, marker('running')], busy: false, workLines: [], jobs: jobs('partial', 'back:j1:m1'), onOpen: () => undefined }))
    expect(short).toContain('aria-label="숙소조사 대화 열기, 다 못 찾음"')
    expect(short).not.toContain('완료')
  })

  it('draws a by-attributed brief as a neutral bubble with the sender caption, and a quiet line when nothing came back', () => {
    const brief: BotMessage = { role: 'user', text: '하카타역 근처 숙소', at: '2026-12-11T00:00:03.000Z', by: { id: 'lead', name: '서아' }, job: 'j1', part: 'm1', key: 'brief:j1:m1' }
    const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'scout', messages: [brief], busy: false, workLines: [], jobs: jobs('failed') }))
    expect(html).toContain('bubble-msg user by-bot')
    expect(html).toContain('서아가 보냄')
    expect(html).toContain('data-testid="sent-quiet"')
    expect(html).toContain('결과를 가져오지 못했어요')
    expect(html).not.toContain('bubble-msg assistant')
    expect(html.replace(/<[^>]+>/g, ' ')).not.toMatch(/j1|m1|scout/)
  })
})
