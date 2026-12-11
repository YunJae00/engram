import { afterEach, expect, it, vi } from 'vitest'
import { ADDED_CLOSE_MS, armAddedClose } from '../src/renderer/src/list/addedClose.js'

afterEach(() => { vi.useRealTimers() })

it('waits once, then closes through whichever function is current, and a cleared wait does not close', () => {
  vi.useFakeTimers()
  let ran = false
  expect(armAddedClose(undefined, () => { ran = true })()).toBeUndefined()
  vi.advanceTimersByTime(ADDED_CLOSE_MS)
  expect(ran).toBe(false)
  let current = 'first'
  const seen: string[] = []
  const stop = armAddedClose('Sodam', () => seen.push(current))
  current = 'later'
  vi.advanceTimersByTime(ADDED_CLOSE_MS - 1)
  expect(seen).toEqual([])
  vi.advanceTimersByTime(1)
  expect(seen).toEqual(['later'])
  const again = armAddedClose('Sodam', () => { ran = true })
  again()
  vi.advanceTimersByTime(ADDED_CLOSE_MS)
  expect(ran).toBe(false)
  stop()
})
