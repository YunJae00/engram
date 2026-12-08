import { beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { DelegatedTask } from 'core'

const mocks = vi.hoisted(() => ({ shown: [] as string[], handlers: new Map<string, Record<string, () => void>>() }))
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => ({ list: true }) },
  Notification: class {
    constructor(private readonly options: { title: string }) {}
    static isSupported() { return true }
    on() {}
    show() { mocks.shown.push(this.options.title) }
  },
}))
const { openRoom, setRoomShell } = await import('../src/main/room-window.js')
const { notifyTask, teamReported } = await import('../src/main/task-notify.js')

const fakeRoom = (room: string) => { const handlers: Record<string, () => void> = {}; mocks.handlers.set(room, handlers); return { on: (name: string, run: () => void) => { handlers[name] = run }, isDestroyed: () => false, destroy: () => undefined } as unknown as BrowserWindow }
const focus = (room: string) => mocks.handlers.get(room)?.['focus']?.()
let making = ''
setRoomShell({ make: () => fakeRoom(making), load: async () => undefined, hidden: true })
const open = async (room: string) => { making = room; await openRoom(room) }

beforeEach(() => { mocks.shown.length = 0; for (const handlers of mocks.handlers.values()) handlers['blur']?.(); vi.stubEnv('ENGRAM_HIDDEN', undefined) })

it('a result gets the OS notice unless its own room window is focused, whichever other window has focus', async () => {
  await open('bot-garden')
  await open('friend-yuna')
  focus('friend-yuna')
  notifyTask({ id: 'closed-room', botId: 'bot-cooking', state: 'done', approvals: [] } as unknown as DelegatedTask, vi.fn(), undefined, [], '요리')
  notifyTask({ id: 'open-other', botId: 'bot-garden', state: 'done', approvals: [] } as unknown as DelegatedTask, vi.fn(), undefined, [], '정원')
  focus('bot-garden')
  notifyTask({ id: 'open-focused', botId: 'bot-garden', state: 'waiting', question: '어느 쪽?', approvals: [] } as unknown as DelegatedTask, vi.fn(), undefined, [], '정원')
  expect(mocks.shown.map(title => title.split(':')[0])).toEqual(['요리', '정원'])
})

it('a teammate milestone follows the same rule: noticed in a closed room, quiet when that room is focused', async () => {
  const member = (state: string) => ({ id: 'm1', parentId: null, role: '하린', state })
  const job = (botId: string, state: string) => ({ id: `job-${botId}`, botId, state: 'running', goal: '자료 정리', approvals: [], team: { members: [member(state), { ...member('working'), id: 'm2' }] } }) as unknown as DelegatedTask
  const voice = async () => ({ name: '모아', level: 'all', transcript: [] })
  await open('bot-focused')
  focus('bot-focused')
  for (const botId of ['bot-closed', 'bot-focused']) {
    await teamReported([job(botId, 'working')], voice, vi.fn(), 0)
    await teamReported([job(botId, 'done')], voice, vi.fn(), 0)
  }
  expect(mocks.shown).toEqual(['모아: 여기까지 했어요'])
})
