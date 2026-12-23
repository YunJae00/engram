import { EventEmitter } from 'node:events'
import type { Page } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import { BrowserLanes } from '../src/main/browser-lanes.js'

function page() {
  let closed = false
  const events = new EventEmitter()
  return Object.assign(events, { url: () => 'https://example.test/report', isClosed: () => closed, close: () => { closed = true; events.emit('close') } }) as unknown as Page
}

describe('browser lane ownership', () => {
  it('keeps the last address after browser shutdown, but forgets it on explicit reset', async () => {
    const lanes = new BrowserLanes(vi.fn()), first = page(), second = page()
    second.url = () => 'https://other.test/docs'
    lanes.set('one', first); lanes.set('two', second)
    lanes.clear()
    await first.close(); await second.close()
    expect(lanes.get('one')).toBeUndefined()
    expect(lanes.lastUrl('one')).toBe('https://example.test/report')
    expect(lanes.lastUrl('two')).toBe('https://other.test/docs')
    lanes.delete('one')
    expect(lanes.lastUrl('one')).toBeUndefined()
  })
  it('drops one lane without touching another and still knows the address it was on', async () => {
    const lanes = new BrowserLanes(vi.fn()), first = page(), second = page()
    lanes.set('one', first); lanes.set('two', second)
    lanes.drop('one')
    await first.close()
    expect(lanes.open()).toEqual(['two'])
    expect(lanes.lastUrl('one')).toBe('https://example.test/report')
  })
  it('refuses to attach a page already owned by another chat', () => {
    const lanes = new BrowserLanes(vi.fn()), first = page(), second = page()
    lanes.set('one', first); lanes.set('two', second)
    expect(() => lanes.set('two', first)).toThrow('another conversation')
    expect(lanes.get('two')).toBe(second)
    expect(lanes.pages('one')).toEqual([first])
  })
  it('returns to the opener when a popup closes without switching another lane', async () => {
    const restored = vi.fn(), lanes = new BrowserLanes(restored)
    const first = page(), second = page(), popup = page(), nested = page()
    lanes.set('one', first)
    lanes.set('two', second)
    lanes.set('one', popup)
    lanes.set('one', nested)
    expect(lanes.owner(first)).toBe('one')
    expect(lanes.pages('one')).toEqual([first, popup, nested])
    await nested.close()
    expect(lanes.get('one')).toBe(popup)
    await popup.close()
    expect(lanes.get('one')).toBe(first)
    expect(lanes.get('two')).toBe(second)
    expect(restored).toHaveBeenLastCalledWith(first, 'one')
    await first.close()
    expect(lanes.get('one')).toBeUndefined()
    expect(lanes.size).toBe(1)
  })

  it('never resurrects a reset lane when its remaining pages close', async () => {
    const restored = vi.fn(), lanes = new BrowserLanes(restored)
    const first = page(), popup = page()
    lanes.set('one', first)
    lanes.set('one', popup)
    lanes.delete('one')
    await popup.close()
    await first.close()
    expect(restored).not.toHaveBeenCalled()
    expect(lanes.size).toBe(0)
    expect(lanes.owner(first)).toBeNull()
  })

  it.each([false, true])('keeps the opener when a closed popup is adopted late (previously adopted: %s)', async (adopted) => {
    const restored = vi.fn(), lanes = new BrowserLanes(restored)
    const first = page(), popup = page()
    lanes.set('one', first)
    if (adopted) lanes.set('one', popup)
    await popup.close()
    restored.mockClear()

    lanes.set('one', popup)

    expect(lanes.get('one')).toBe(first)
    expect(lanes.pages('one')).toEqual([first])
    expect(lanes.owner(popup)).toBeNull()
    expect(restored).not.toHaveBeenCalled()
  })
  it('says which lanes have a page each time that set changes, and none once the browser link drops', async () => {
    const seen: string[][] = []
    const lanes: BrowserLanes = new BrowserLanes(vi.fn(), () => seen.push(lanes.open()))
    const first = page(), popup = page(), other = page()
    lanes.set('bot-kiln@clay', first)
    lanes.set('bot-kiln@clay', popup)
    lanes.set('bot-kiln@glaze', other)
    await popup.close()
    await other.close()
    lanes.set('bot-kiln@glaze', page())
    lanes.clear()
    lanes.clear()
    expect(seen).toEqual([['bot-kiln@clay'], ['bot-kiln@clay', 'bot-kiln@glaze'], ['bot-kiln@clay'], ['bot-kiln@clay', 'bot-kiln@glaze'], []])
    lanes.set('bot-clay', page())
    lanes.delete('bot-clay')
    lanes.delete('bot-clay')
    expect(seen.slice(5)).toEqual([['bot-clay'], []])
  })
})
