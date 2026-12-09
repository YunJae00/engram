import { expect, it } from 'vitest'
import { closeRoom, onRoomWindows, openRoom, roomWindows, setRoomShell, showInMain } from '../src/main/room-window.js'
import { shownAfter } from '../src/renderer/src/lib/shownRoom.js'

type Win = { events: Record<string, () => void>; gone: boolean; on(name: string, run: () => void): void; isDestroyed(): boolean; isMinimized(): boolean; restore(): void; show(): void; focus(): void; close(): void; destroy(): void }

it('however a room\'s window goes away, the list knows the same open windows as the main process and the next click shows the room in the main window', async () => {
  const made: Win[] = []
  const make = (): Win => {
    const end = () => { if (win.gone) return; win.gone = true; win.events['closed']?.() }
    const win: Win = { events: {}, gone: false, on: (name, run) => { win.events[name] = run }, isDestroyed: () => win.gone, isMinimized: () => false, restore: () => undefined, show: () => undefined, focus: () => undefined, close: end, destroy: end }
    made.push(win)
    return win
  }
  setRoomShell({ make: make as never, load: async () => undefined })
  let away: ReadonlySet<string> = new Set(roomWindows()), selected: string | null = 'bom', sent = 0
  onRoomWindows(rooms => { sent++; const now = new Set(rooms); selected = shownAfter(selected, null, away, now); away = now })
  const same = () => expect([...away].sort()).toEqual(roomWindows().sort())
  const click = (room: string) => { expect(away.has(room)).toBe(false); expect(showInMain(room)).toBe(true) }
  const ways: [string, (room: string, win: Win) => void][] = [
    ['the person closes it', (_room, win) => win.close()],
    ['the app closes it', room => closeRoom(room)],
    ['its bot is taken off a shared card and put back', room => { closeRoom(room); closeRoom(room) }],
    ['the window is destroyed', (_room, win) => win.destroy()],
  ]
  for (const [way, close] of ways) {
    const room = `friend-${way.length}`, before = sent
    await openRoom('friend-stays')
    await openRoom(room)
    expect(away.has(room), way).toBe(true)
    expect(showInMain(room), way).toBe(false)
    same()
    close(room, made.at(-1)!)
    expect(made.at(-1)!.gone, way).toBe(true)
    expect(sent - before, way).toBeGreaterThanOrEqual(2)
    same()
    expect(roomWindows(), way).toEqual(['friend-stays'])
    click(room)
    await openRoom(room)
    same()
    closeRoom(room)
    same()
    click(room)
  }
})

it('a room that moves to its own window leaves the main window for the room shown before it, and a closed window\'s room is shown when nothing else is', () => {
  const none = new Set<string>()
  expect(shownAfter('a', 'b', none, new Set(['a']))).toBe('b')
  expect(shownAfter('a', 'b', none, new Set(['a', 'b']))).toBe(null)
  expect(shownAfter('a', 'a', none, new Set(['a']))).toBe(null)
  expect(shownAfter('a', 'b', none, new Set(['c']))).toBe('a')
  expect(shownAfter(null, 'b', new Set(['c']), none)).toBe('c')
  expect(shownAfter('a', null, new Set(['c']), none)).toBe('a')
})
