import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomJobs: async () => ({ jobs: [] }) } }))
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import { ActivityLine } from '../src/renderer/src/components/ActivityLine.js'
import { roomActivity, roomWork } from '../src/renderer/src/lib/sentTurn.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import type { RoomJobsDto, RoomPartState } from '../src/shared/ipc-types-1.js'

const pal = 'friend-0a1b2c3d4e5f6a7b-b9'
const own = 'bot-own'
const idle = { busy: false, workLines: [] }
const brief: BotMessage = { role: 'user', text: '주말 열람실 운영 시간 알려줘', at: '2026-12-12T02:00:00.000Z', by: { id: 'lead', name: '보람' }, job: 'j7', part: 'm3', key: 'brief:j7:m3' }
const ledger = (room: string, state: RoomPartState): RoomJobsDto => ({ jobs: [{ id: 'j7', parts: [{ id: 'm3', receiver: { id: room, name: '모래' }, state }] }] })
const draw = (room: string, thread: { busy: boolean; workLines: string[] }, jobs: RoomJobsDto, messages: BotMessage[] = [brief]) => {
  const work = roomWork(thread, jobs, room), self = { id: room, name: '모래' }, chat = renderToStaticMarkup(createElement(BotMessages, { scope: room, messages, self, ...work }))
  expect(chat).not.toMatch(/bots-typing|activity-/)
  return chat + renderToStaticMarkup(createElement(ActivityLine, { now: roomActivity(threadT('ko'), messages, work, self, new Map()) }))
}

describe('room work comes from the job ledger for every room kind', () => {
  it('a friend\'s bot room shows the status line above its input while a delegated part runs there, never a row in the thread, and none once it ends', () => {
    expect(roomWork(idle, ledger(pal, 'running'), pal).busy).toBe(true)
    expect(draw(pal, idle, ledger(pal, 'running'))).toContain('data-testid="bots-typing"')
    for (const state of ['done', 'partial', 'failed', 'waiting'] as const) {
      expect(roomWork(idle, ledger(pal, state), pal).busy).toBe(false)
      expect(draw(pal, idle, ledger(pal, state))).not.toContain('data-testid="bots-typing"')
    }
  })

  it('a part running in another room does not make this room busy', () => {
    expect(roomWork(idle, ledger(own, 'running'), pal).busy).toBe(false)
    expect(draw(pal, idle, ledger(own, 'running'))).not.toContain('data-testid="bots-typing"')
  })

  it('an own bot room keeps its own streaming state and step lines, with or without a part', () => {
    const thread = { busy: true, workLines: ['search_web: 열람실'] }
    expect(roomWork(thread, { jobs: [] }, own)).toEqual({ busy: true, workLines: thread.workLines, awaitingModel: false, speakers: {}, jobs: { jobs: [] }, makers: [] })
    expect(roomWork(idle, { jobs: [] }, own).busy).toBe(false)
    expect(roomWork(idle, ledger(own, 'running'), own).busy).toBe(true)
    expect(draw(own, idle, { jobs: [] }, [{ role: 'user', text: '안녕' }])).not.toContain('data-testid="bots-typing"')
  })

  it('every room view hands its thread the one derived room work, never fixed busy or step props', () => {
    const source = readFileSync(new URL('../src/renderer/src/views/RoomView.tsx', import.meta.url), 'utf8')
    const rooms = [...source.matchAll(/^function (\w*Room)\(/gm)].map(match => match[1])
    expect(rooms).toEqual(['Room'])
    for (const room of rooms) {
      const body = source.slice(source.indexOf(`function ${room}(`)).split(/\n}\n/)[0]!
      expect(body, room).toMatch(/const work = useRoomWork\(room\)/)
      const threads = [...body.matchAll(/<BotMessages\b[^>]*>/g)].map(match => match[0])
      expect(threads.length, room).toBe(1)
      for (const tag of threads) {
        expect(tag, room).toContain('{...work}')
        expect(tag, room).not.toMatch(/\s(busy|workLines|jobs)=/)
      }
    }
  })
})
