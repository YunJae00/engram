import { expect, it, vi } from 'vitest'
import type { ListRows } from 'core'
import { unreadBadge, unreadTotal } from '../src/main/unread-badge.js'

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
