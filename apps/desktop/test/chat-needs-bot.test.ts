import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { botChatRequest } from '../src/main/chat-request.js'

const SRC = resolve(import.meta.dirname, '../src/renderer/src')
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(one => one.isDirectory() ? files(join(dir, one.name)) : /\.tsx?$/.test(one.name) ? [join(dir, one.name)] : [])

const chatRequests = (): { file: string; botId: boolean }[] => files(SRC).flatMap(file => [...readFileSync(file, 'utf8').matchAll(/\bchatSend\(\{([^}]*)\}/g)].map(([, fields]) => ({ file: relative(SRC, file), botId: /\bbotId\b/.test(fields!) })))

describe('every chat request the renderer sends', () => {
  it('names the bot it is for', () => {
    expect(chatRequests().length).toBeGreaterThan(0)
    expect(chatRequests().filter(one => !one.botId).map(one => one.file)).toEqual([])
  })
})

describe('a chat request main is handed', () => {
  it('is refused when it names no bot, whatever it says', () => {
    for (const asked of [{ engineId: '', message: '지난 분기 회의록에서 예산 얘기만 뽑아줘', history: [] }, { engineId: '', message: 'hello', history: [], botId: '' }, { engineId: '', message: 'x', history: [], botId: 7 }, null, 'just text'])
      expect(() => botChatRequest(asked)).toThrow()
  })

  it('passes a request for a bot through as it is', () => {
    const asked = { engineId: '', message: '이번 주 날씨 정리해 줄래?', history: [], botId: 'b-1', channel: 'bot-b-1' }
    expect(botChatRequest(asked)).toBe(asked)
  })

  it('keeps the turn the renderer opened, and drops one that is not a plain id', () => {
    const asked = { engineId: '', message: '출장비 합계 알려줘', history: [], botId: 'b-1', turn: 't-mf3k2-4' }
    expect(botChatRequest(asked).turn).toBe('t-mf3k2-4')
    for (const turn of [7, '', '../../x', 'x'.repeat(65), { id: 't' }]) expect(botChatRequest({ ...asked, turn })).not.toHaveProperty('turn')
  })
  it('keeps the message a reply answers, and drops a reply target that is not a plain id while keeping the rest', () => {
    const asked = { engineId: '', message: '그거 몇 시까지야?', history: [], botId: 'b-1', turn: 't-q8', re: '0b5e3c1a-77d2-4f0e-9a51-2c4d6e8f1a3b' }
    expect(botChatRequest(asked).re).toBe('0b5e3c1a-77d2-4f0e-9a51-2c4d6e8f1a3b')
    for (const re of [3, '', 'a/b', 'y'.repeat(65), ['r1']]) expect(botChatRequest({ ...asked, re })).toEqual({ engineId: '', message: '그거 몇 시까지야?', history: [], botId: 'b-1', turn: 't-q8' })
  })
})
