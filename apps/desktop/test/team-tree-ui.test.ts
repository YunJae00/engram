import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ListRows } from 'core'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')
const { ListBody } = await import('../src/renderer/src/list/ListWindow.js')
const { roomActivity, roomWork } = await import('../src/renderer/src/lib/sentTurn.js')
const { threadT } = await import('../src/renderer/src/lib/threadLang.js')

const SRC = join(__dirname, '../src/renderer/src')
const code = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(one => one.isDirectory() ? code(join(dir, one.name)) : /\.tsx?$/.test(one.name) ? [join(dir, one.name)] : [])
const TEAM_CONTROL = /team-card|sidebar-team|team-summary|team-tree|data-member-id|TeamTree|TeamSummary|SidebarTeam/
const at = (second: number) => `2026-01-02T00:00:${String(second).padStart(2, '0')}.000Z`
const thread = (messages: BotMessage[], extra: { busy?: boolean; workLines?: string[] } = {}) => renderToStaticMarkup(createElement(BotMessages, {
  messages, self: { id: 'lead', name: '리드' }, bots: [{ id: 'jimin', name: '지민' }] as never, busy: extra.busy ?? false, typing: false, workLines: extra.workLines ?? [],
}))
const said = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

describe('a team the person sees', () => {
  it('has no team tree, summary card or sidebar team line left in the product', () => {
    for (const gone of ['components/TeamSummary.tsx', 'components/TeamTree.tsx', 'i18n-team.ts', 'i18n-ko-team.ts', 'lib/teamView.ts', 'lib/teamLive.ts']) expect(existsSync(join(SRC, gone)), gone).toBe(false)
    expect(code(SRC).filter(file => TEAM_CONTROL.test(readFileSync(file, 'utf8')))).toEqual([])
  })

  it('shows no team control in the list window, only rows for each bot', () => {
    const rows: ListRows = { people: [{ rows: [
      { room: 'lead', kind: 'bot', name: '리드', line: '지민에게 맡겼어요.', lang: 'ko', mine: false, unread: 0, working: true, primary: true },
      { room: 'jimin', kind: 'bot', name: '지민', line: '', lang: 'ko', mine: false, unread: 0, working: true },
    ] }], chats: [] }
    const html = renderToStaticMarkup(createElement(ListBody, { rows, personName: '윤재', onSettings: () => undefined }))
    expect(html).not.toMatch(TEAM_CONTROL)
    expect(html).not.toMatch(/aria-expanded="(?:true|false)"[^>]*aria-controls/)
    expect([...html.matchAll(/data-testid="list-row-([^"]+)"/g)].map(match => match[1])).toEqual(['lead', 'jimin'])
  })

  it('shows no team control in a room; the room is only the thread, its asks and the composer', () => {
    const room = readFileSync(join(SRC, 'views/RoomView.tsx'), 'utf8')
    expect(room).not.toMatch(TEAM_CONTROL)
    expect(room).not.toMatch(/tasksList|activeTeams|members/)
  })

  it('tells the person what the lead is doing with its team in the one status line, never as tool steps', () => {
    const lines = ['assign: 지민 · 숙소 비교', 'said: 지민에게 숙소 비교를 맡겼어요.', 'ask_peer: 지민', 'said: 지민이 세 곳을 찾았어요.']
    const html = thread([{ role: 'user', text: '부산 숙소 찾아줘', at: at(1) }, { role: 'assistant', text: '', streaming: true }], { busy: true, workLines: lines })
    expect(html).not.toMatch(/activity-|bots-typing/)
    expect(roomActivity(threadT('ko'), [], roomWork({ busy: true, workLines: lines }, { jobs: [] }, 'lead'), { id: 'lead', name: '리드' }, new Map())).toEqual({ names: '리드', label: '일하는 중' })
    expect(said(html)).not.toContain('지민이 세 곳을 찾았어요.')
    expect(said(html)).not.toContain('지민에게 숙소 비교를 맡겼어요.')
    expect(html).not.toMatch(/assign|ask_peer|숙소 비교<|team-member/)
  })

  it('shows a teammate\'s own answer as its own bubble under its name, apart from the lead', () => {
    const html = thread([
      { role: 'user', text: '부산 숙소 찾아줘', at: at(1) },
      { role: 'assistant', text: '지민에게 맡겼어요.', at: at(2) },
      { role: 'assistant', text: '세 곳 비교표예요.', at: at(3), by: { id: 'jimin', name: 'jimin-old' } },
      { role: 'assistant', text: '지민 표를 정리했어요.', at: at(4) },
    ])
    const speakers = [...html.matchAll(/data-testid="bubble-speaker">.*?<span>([^<]+)<\/span>/g)].map(match => match[1])
    expect(speakers).toEqual(['리드', '지민', '리드'])
    expect(html.indexOf('세 곳 비교표예요.')).toBeGreaterThan(html.indexOf('지민에게 맡겼어요.'))
    expect(html.indexOf('세 곳 비교표예요.')).toBeLessThan(html.indexOf('지민 표를 정리했어요.'))
  })

  it('says a finished or failed team turn in plain chat text with no state chips', () => {
    const html = thread([
      { role: 'user', text: '회의록 한 장으로 묶어줘', at: at(1) },
      { role: 'assistant', text: '연결이 끊겼어요.', at: at(2), error: true, by: { id: 'jimin', name: '지민' } },
      { role: 'assistant', text: '지민은 멈췄고, 나머지는 끝냈어요.', at: at(3) },
    ])
    expect(said(html)).toContain('지민은 멈췄고, 나머지는 끝냈어요.')
    expect(html).not.toMatch(/team-member|data-dim=|모두 끝|해산/)
  })
})
