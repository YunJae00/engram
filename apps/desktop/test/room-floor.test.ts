import { expect, it } from 'vitest'
import { roomFloor } from '../src/main/room-floor.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

const drained = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }

it('the first member to show words holds the room; finished replies go next in the order they finished, then the next one still writing', async () => {
  const floor = roomFloor(), order: string[] = []
  const shown = (room: string, bot: string, finished: boolean) => floor.take(room, bot, finished).then(() => { order.push(bot) })
  void shown('group-q', 'bot-a', false)
  void shown('group-q', 'bot-b', false)
  void shown('group-q', 'bot-c', true)
  void shown('group-q', 'bot-b', true)
  void shown('group-other', 'bot-d', false)
  await drained()
  expect(order).toEqual(['bot-a', 'bot-d'])
  expect(floor.holds('group-q', 'bot-a')).toBe(true)
  floor.leave('group-q', 'bot-a')
  await drained()
  expect(order).toEqual(['bot-a', 'bot-d', 'bot-c'])
  floor.leave('group-q', 'bot-c')
  await drained()
  expect(order).toEqual(['bot-a', 'bot-d', 'bot-c', 'bot-b', 'bot-b'])
  floor.leave('group-q', 'bot-b')
  expect(floor.holds('group-q', 'bot-b')).toBe(false)
})

it('a member whose turn ends while it waits for the room is let go at once and never blocks the room', async () => {
  const floor = roomFloor(), order: string[] = []
  void floor.take('group-s', 'bot-a', false)
  void floor.take('group-s', 'bot-b', false).then(() => { order.push('bot-b') })
  void floor.take('group-s', 'bot-c', false).then(() => { order.push('bot-c') })
  floor.leave('group-s', 'bot-b')
  await drained()
  expect(order).toEqual(['bot-b'])
  expect(floor.holds('group-s', 'bot-a')).toBe(true)
  floor.leave('group-s', 'bot-a')
  await drained()
  expect(order).toEqual(['bot-b', 'bot-c'])
  expect(floor.holds('group-s', 'bot-c')).toBe(true)
})
