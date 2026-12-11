import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NativeSurface } from '../src/renderer/src/components/NativeSurface.js'
import { crossFade, mountNativeSurface, tabChange } from '../src/renderer/src/lib/nativeSurfaces.js'

const layout = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('../src/renderer/src/api.js', () => ({ api: { nativeLayout: layout } }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks() })

it('keeps idle layout work at heartbeat rate and coalesces resize events', async () => {
  vi.useFakeTimers()
  let resize!: () => void
  let mutation!: (records: MutationRecord[]) => void
  const listeners = new Map<string, (event: Event) => void>()
  class FakeElement {
    closest() { return this }
    contains() { return false }
  }
  vi.stubGlobal('Element', FakeElement)
  const rect = vi.fn(() => ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 }))
  let moving = false
  const element = { dataset: {} as Record<string, string>, getBoundingClientRect: rect, parentElement: null, closest: (selector: string) => moving && selector.includes('[data-motion]') ? element : null }
  let modal = false
  vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible' }))
  vi.stubGlobal('innerWidth', 1000); vi.stubGlobal('innerHeight', 800)
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.stubGlobal('document', { body: {}, querySelectorAll: () => modal ? [{ contains: () => false, getBoundingClientRect: rect }] : [], elementFromPoint: () => element, addEventListener: (name: string, callback: (event: Event) => void) => listeners.set(name, callback), removeEventListener: vi.fn() })
  vi.stubGlobal('MutationObserver', class { constructor(callback: (records: MutationRecord[]) => void) { mutation = callback } observe() {} disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback } observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  const placed = vi.fn()
  const unmount = mountNativeSurface(element as unknown as HTMLElement, 'fixture', placed)
  try {
    await vi.advanceTimersByTimeAsync(5000)
    expect(rect).toHaveBeenCalledTimes(6)
    const before = rect.mock.calls.length
    for (let i = 0; i < 100; i++) { resize(); mutation([]) }
    await vi.advanceTimersByTimeAsync(16)
    expect(rect).toHaveBeenCalledTimes(before + 1)
    expect(layout).toHaveBeenCalled()
    const afterResize = rect.mock.calls.length
    for (let i = 0; i < 100; i++) {
      const target = new FakeElement()
      listeners.get('scroll')!({ target } as unknown as Event)
      mutation([{ target } as unknown as MutationRecord])
    }
    await vi.advanceTimersByTimeAsync(16)
    expect(rect).toHaveBeenCalledTimes(afterResize)
    modal = true; resize(); await vi.advanceTimersByTimeAsync(16)
    expect(placed).toHaveBeenLastCalledWith(null)
    expect(layout).toHaveBeenLastCalledWith([])
    modal = false; resize(); await vi.advanceTimersByTimeAsync(16)
    expect(placed).toHaveBeenLastCalledWith('')
    expect(layout).toHaveBeenLastCalledWith([expect.objectContaining({ lane: 'fixture' })])
    moving = true; resize(); await vi.advanceTimersByTimeAsync(16)
    expect(placed).toHaveBeenLastCalledWith(null)
    expect(layout).toHaveBeenLastCalledWith([])
    moving = false; resize(); await vi.advanceTimersByTimeAsync(16)
    expect(placed).toHaveBeenLastCalledWith('')
    expect(layout).toHaveBeenLastCalledWith([expect.objectContaining({ lane: 'fixture' })])
    expect(layout.mock.lastCall).toEqual([[expect.not.objectContaining({ page: expect.anything() })]])
    element.dataset['page'] = 'outgoing'; resize(); await vi.advanceTimersByTimeAsync(16)
    expect(layout).toHaveBeenLastCalledWith([expect.objectContaining({ lane: 'fixture', page: 'outgoing' })])
    expect(placed).toHaveBeenLastCalledWith('outgoing')
    let finish!: () => void
    layout.mockImplementationOnce(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined) }))
    element.dataset['page'] = 'incoming'; resize(); await vi.advanceTimersByTimeAsync(16)
    expect(layout).toHaveBeenLastCalledWith([expect.objectContaining({ page: 'incoming' })])
    expect(placed).toHaveBeenLastCalledWith('outgoing')
    finish(); await vi.advanceTimersByTimeAsync(0)
    expect(placed).toHaveBeenLastCalledWith('incoming')
    layout.mockImplementationOnce(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined) }))
    element.dataset['page'] = 'later'; resize(); await vi.advanceTimersByTimeAsync(16)
    modal = true; resize(); await vi.advanceTimersByTimeAsync(16)
    finish(); await vi.advanceTimersByTimeAsync(0)
    expect(placed).toHaveBeenLastCalledWith(null)
    expect(placed).not.toHaveBeenCalledWith('later')
  } finally { unmount() }
  expect(vi.getTimerCount()).toBe(0)
})

it('a tab change shows the page being left before the new one, and the new one over it before the wait', async () => {
  const steps: string[] = []
  const shot = async (tab: string) => { steps.push(`shot ${tab}`); return `image of ${tab}` }
  await crossFade('harbour', 'ferry', shot, images => steps.push(`show ${images.join(' + ')}`), async () => { steps.push('wait') })
  expect(steps).toEqual(['shot harbour', 'show image of harbour', 'shot ferry', 'show image of harbour + image of ferry', 'wait'])
})

it('a tab change with no picture of the page being left shows nothing and does not wait, and one with no picture of the new page keeps the old picture and does not wait', async () => {
  const shown: string[][] = []
  const wait = vi.fn(async () => undefined)
  await crossFade('harbour', 'ferry', async () => null, images => shown.push(images), wait)
  expect(shown).toEqual([])
  await crossFade('harbour', 'ferry', async tab => tab === 'harbour' ? 'kept' : null, images => shown.push(images), wait)
  expect(shown).toEqual([['kept']])
  expect(wait).not.toHaveBeenCalled()
})

it('a tab still loading is not placed or pictured: the page being left stays until the new one has loaded, then the two fade', () => {
  expect(tabChange('harbour', 'ferry', true, true, true)).toBe('stay')
  expect(tabChange('harbour', 'ferry', false, true, true)).toBe('fade')
  expect(tabChange('harbour', 'harbour', false, true, true)).toBe('stay')
  expect(tabChange('harbour', '', true, true, true)).toBe('cut')
  expect(tabChange('harbour', 'ferry', false, false, true)).toBe('cut')
})

it('a loading tab is never placed, whatever was up before: the first one, and one changed to out of sight, wait until loaded', () => {
  expect(tabChange('', 'ferry', true, true, true)).toBe('stay')
  expect(tabChange('', 'ferry', false, true, true)).toBe('cut')
  expect(tabChange('harbour', 'ferry', true, false, true)).toBe('stay')
  expect(tabChange('', 'ferry', true, false, true)).toBe('stay')
})

it('the first tab, still loading, leaves the stage clear: the surface is out of the layout and names no page until the tab has loaded', () => {
  const draw = (loading: boolean) => renderToStaticMarkup(createElement(NativeSurface, { lane: 'quay', tab: 'ferry', tabs: ['ferry'], loading }))
  expect(draw(true)).toMatch(/ hidden=""/)
  expect(draw(true)).not.toContain('data-page')
  expect(draw(false)).toContain('data-page="ferry"')
  expect(draw(false)).not.toMatch(/ hidden=""/)
})

it('a page that closed while the next tab loads is let go, whatever else is true, so nothing stale is asked for; once let go the surface waits like a first tab', () => {
  for (const loading of [true, false]) for (const active of [true, false]) expect(tabChange('harbour', 'ferry', loading, active, false)).toBe('drop')
  expect(tabChange('harbour', '', false, true, false)).toBe('drop')
  expect(tabChange('', 'ferry', true, true, false)).toBe('stay')
  expect(tabChange('', 'ferry', false, true, false)).toBe('cut')
  expect(tabChange('', '', false, true, false)).toBe('stay')
})
