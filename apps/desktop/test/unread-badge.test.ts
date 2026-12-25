import { expect, it, vi } from 'vitest'
import type { ListRows } from 'core'
import { BADGE_SIZE, badgeBitmap, badgeLabel, taskbarBadge, unreadBadge, unreadTotal } from '../src/main/unread-badge.js'

const list = (...unread: number[][]): ListRows => ({ people: unread.map(section => ({ rows: section.map((count, at) => ({ room: `r${at}`, kind: 'bot' as const, name: 'n', line: '', lang: 'ko' as const, mine: false, unread: count, working: false })) })), chats: [] })

it('the badge is the sum of every row\'s unread count across my bots and every friend\'s section', () => {
  expect(unreadTotal(list([0, 2], [5], [0]))).toBe(7)
  expect(unreadTotal(list())).toBe(0)
})

it('the count is set when it changes, and the window flashes only when it grows while the window is not in front', () => {
  const host = { setCount: vi.fn(), flash: vi.fn(), focused: vi.fn(() => false) }
  const show = unreadBadge(host)
  show(list([0]))
  expect(host.setCount).not.toHaveBeenCalled()
  show(list([2]))
  expect(host.setCount).toHaveBeenLastCalledWith(2)
  expect(host.flash).toHaveBeenCalledTimes(1)
  show(list([2]))
  expect(host.setCount).toHaveBeenCalledTimes(1)
  show(list([1]))
  expect(host.setCount).toHaveBeenLastCalledWith(1)
  expect(host.flash).toHaveBeenCalledTimes(1)
  host.focused.mockReturnValue(true)
  show(list([4]))
  expect(host.setCount).toHaveBeenLastCalledWith(4)
  expect(host.flash).toHaveBeenCalledTimes(1)
  show(list([0]))
  expect(host.setCount).toHaveBeenLastCalledWith(0)
})

it('the Windows taskbar gets the count as a small drawn image with its words, 9+ above nine, and nothing at zero', () => {
  const win = { setOverlayIcon: vi.fn() }
  const image = (pixels: Buffer) => ({ bytes: pixels.length })
  const describe = (count: string) => `unread ${count}`
  taskbarBadge(win, 3, image, describe)
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith({ bytes: BADGE_SIZE * BADGE_SIZE * 4 }, 'unread 3')
  taskbarBadge(win, 14, image, describe)
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith({ bytes: BADGE_SIZE * BADGE_SIZE * 4 }, 'unread 14')
  taskbarBadge(win, 0, image, describe)
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
  expect(() => taskbarBadge(undefined, 2, image, describe)).not.toThrow()
  expect([1, 9, 10, 250].map(badgeLabel)).toEqual(['1', '9', '9+', '9+'])
})

it('the drawn count is white digits on a red disc with clear corners, and each count draws differently', () => {
  const white = (pixels: Buffer) => { let lit = 0; for (let at = 0; at < pixels.length; at += 4) if (pixels[at] === 255 && pixels[at + 1] === 255 && pixels[at + 2] === 255) lit++; return lit }
  const drawn = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '9+'].map(badgeBitmap)
  for (const pixels of drawn) {
    expect(pixels.length).toBe(BADGE_SIZE * BADGE_SIZE * 4)
    expect([...pixels.subarray(0, 4)]).toEqual([0, 0, 0, 0])
    expect([...pixels.subarray((BADGE_SIZE + 1) * 4 * 2, (BADGE_SIZE + 1) * 4 * 2 + 4)]).toEqual([0, 0, 0, 0])
    expect(white(pixels)).toBeGreaterThan(40)
  }
  expect([...drawn[0]!.subarray(16 * BADGE_SIZE * 4 + 8, 16 * BADGE_SIZE * 4 + 12)]).toEqual([77, 72, 229, 255])
  expect(new Set(drawn.map(pixels => pixels.toString('base64'))).size).toBe(drawn.length)
  expect(white(drawn[0]!)).toBe(8 * 16)
  expect(white(drawn[9]!)).toBe((12 + 5) * 9)
})
