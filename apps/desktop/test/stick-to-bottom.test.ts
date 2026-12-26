import { afterEach, expect, it, vi } from 'vitest'
const held = vi.hoisted(() => ({ current: undefined as unknown }))
const seen = vi.hoisted(() => ({ away: false }))
vi.mock('react', () => ({ useRef: () => held, useLayoutEffect: (effect: () => void) => effect(), useEffect: () => undefined, useState: () => [seen.away, (next: boolean) => { seen.away = next }], useCallback: (run: () => void) => run }))
import { useStickToBottom } from '../src/renderer/src/lib/useStickToBottom.js'
afterEach(() => { held.current = undefined; seen.away = false; vi.unstubAllGlobals() })
const tokens = () => { vi.stubGlobal('document', { documentElement: {} }); vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => name === '--ease' ? 'cubic-bezier(0.2, 0.8, 0.2, 1)' : '220ms' })) }

it('returns to a new user turn even if its reply already ended, while preserving readers on other updates, and says when the reader is away from the foot', () => {
  const events = new Map<string, () => void>()
  let paint: ((now: number) => void) | undefined
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  tokens()
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => { paint = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { paint = undefined })
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  vi.stubGlobal('MutationObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  const list = {
    scrollTop: 0, scrollHeight: 1000, clientHeight: 100, children: [], querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0 }),
    addEventListener: (event: string, callback: () => void) => events.set(event, callback), removeEventListener: vi.fn(),
  }
  const ref = { current: list as unknown as HTMLElement }
  const previous = [{ role: 'user' }, { role: 'assistant', streaming: false }]
  expect(useStickToBottom(ref, previous, 'one').away).toBe(false)
  expect(list.scrollTop).toBe(900)
  list.scrollTop = 100; events.get('scroll')!()
  expect(seen.away).toBe(true)
  useStickToBottom(ref, [...previous, { role: 'assistant', streaming: false }], 'one')
  expect(list.scrollTop).toBe(100)
  expect(paint).toBeUndefined()
  expect(seen.away).toBe(true)
  useStickToBottom(ref, [...previous, { role: 'user' }, { role: 'assistant', streaming: false }], 'one')
  expect(list.scrollTop).toBe(900)
  expect(paint).toBeUndefined()
  expect(seen.away).toBe(false)
  list.scrollTop = 200; events.get('scroll')!()
  expect(seen.away).toBe(true)
  useStickToBottom(ref, previous, 'one').toFoot()
  expect(seen.away).toBe(false)
})

it('keeps a reader where they moved the thread, up or down, even when the move lands before its scroll event or during a glide to the foot', () => {
  const events = new Map<string, () => void>()
  let paint: ((now: number) => void) | undefined
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  tokens()
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => { paint = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { paint = undefined })
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  vi.stubGlobal('MutationObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  const list = {
    scrollTop: 0, scrollHeight: 2000, clientHeight: 200, children: [], querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0 }),
    addEventListener: (event: string, callback: () => void) => events.set(event, callback), removeEventListener: vi.fn(),
  }
  const ref = { current: list as unknown as HTMLElement }
  const turns = [{ role: 'user' }, { role: 'assistant', streaming: false }]
  useStickToBottom(ref, turns, 'two')
  expect(list.scrollTop).toBe(1800)
  list.scrollTop = 700
  list.scrollHeight = 2400
  useStickToBottom(ref, turns, 'two')
  expect(paint).toBeUndefined()
  expect(list.scrollTop).toBe(700)
  expect(seen.away).toBe(true)
  events.get('scroll')!()
  expect(list.scrollTop).toBe(700)
  useStickToBottom(ref, turns, 'two').toFoot()
  expect(paint).toBeTypeOf('function')
  paint!(performance.now() + 100)
  expect(list.scrollTop).toBeGreaterThan(700)
  expect(list.scrollTop).toBeLessThan(2200)
  list.scrollTop = 1900; events.get('scroll')!()
  expect(paint).toBeUndefined()
  expect(seen.away).toBe(true)
  list.scrollHeight = 2600
  useStickToBottom(ref, turns, 'two')
  expect(list.scrollTop).toBe(1900)
  expect(paint).toBeUndefined()
})

it('a short move up stays put while words arrive, a wheel that does not leave the foot keeps following, and text changes do not watch every character', () => {
  const events = new Map<string, (event?: { deltaY?: number }) => void>()
  let paint: ((now: number) => void) | undefined
  let observed: { characterData?: boolean; childList?: boolean; subtree?: boolean } | undefined
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  tokens()
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => { paint = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { paint = undefined })
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  vi.stubGlobal('MutationObserver', class { observe = (_node: unknown, options: { characterData?: boolean; childList?: boolean; subtree?: boolean }) => { observed = options }; disconnect = vi.fn() })
  const list = {
    scrollTop: 0, scrollHeight: 2000, clientHeight: 200, children: [], querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0 }),
    addEventListener: (event: string, callback: (event?: { deltaY?: number }) => void) => events.set(event, callback), removeEventListener: vi.fn(),
  }
  const ref = { current: list as unknown as HTMLElement }
  const turns = [{ role: 'user' }, { role: 'assistant', streaming: true }]
  useStickToBottom(ref, turns, 'three')
  expect(list.scrollTop).toBe(1800)
  expect(observed).toEqual({ childList: true, subtree: true })
  events.get('wheel')!({ deltaY: -20 })
  list.scrollHeight = 2300
  useStickToBottom(ref, turns, 'three')
  expect(paint).toBeTypeOf('function')
  paint!(performance.now() + 300)
  expect(list.scrollTop).toBe(2100)
  list.scrollTop = 2080
  events.get('scroll')!()
  expect(seen.away).toBe(false)
  paint = undefined
  list.scrollHeight = 2800
  useStickToBottom(ref, turns, 'three')
  expect(list.scrollTop).toBe(2080)
  expect(paint).toBeUndefined()
  expect(seen.away).toBe(true)
  list.scrollTop = 2596
  events.get('scroll')!()
  list.scrollHeight = 3000
  useStickToBottom(ref, turns, 'three')
  expect(paint).toBeTypeOf('function')
})

it('follows a new answer card only until its top reaches the top of the thread, then lets it grow below, and goes to the foot on request', () => {
  const events = new Map<string, () => void>()
  let paint: ((now: number) => void) | undefined
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  tokens()
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => { paint = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { paint = undefined })
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  vi.stubGlobal('MutationObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  const row = (kind: string, offset: number) => ({ offset, matches: (selector: string) => selector === kind, getBoundingClientRect: () => ({ top: offset - list.scrollTop }) })
  const rows: ReturnType<typeof row>[] = [row('.bubble-turn.mine', 100), row('.bubble-msg.assistant', 160)]
  const list = {
    scrollTop: 0, scrollHeight: 400, clientHeight: 300, children: [], querySelectorAll: () => rows,
    getBoundingClientRect: () => ({ top: 0 }),
    addEventListener: (event: string, callback: () => void) => events.set(event, callback), removeEventListener: vi.fn(),
  }
  const ref = { current: list as unknown as HTMLElement }
  const turns = [{ role: 'user' }, { role: 'assistant', streaming: false }]
  useStickToBottom(ref, turns, 'four')
  expect(list.scrollTop).toBe(100)
  list.scrollHeight = 2000
  useStickToBottom(ref, turns, 'four')
  paint!(performance.now() + 300)
  expect(list.scrollTop).toBe(1700)

  const asked = [...turns, { role: 'user' }]
  rows.push(row('.bubble-turn.mine', 1950))
  list.scrollHeight = 2050
  useStickToBottom(ref, asked, 'four')
  paint!(performance.now() + 300)
  expect(list.scrollTop).toBe(1750)
  expect(seen.away).toBe(false)

  const answered = [...asked, { role: 'assistant', streaming: true }]
  rows.push(row('.bubble-msg.assistant', 2020))
  list.scrollHeight = 2400
  useStickToBottom(ref, answered, 'four')
  paint!(performance.now() + 300)
  expect(list.scrollTop).toBe(2020)
  expect(seen.away).toBe(true)
  paint = undefined
  list.scrollHeight = 3200
  useStickToBottom(ref, answered, 'four')
  expect(paint).toBeUndefined()
  expect(list.scrollTop).toBe(2020)

  useStickToBottom(ref, answered, 'four').toFoot()
  paint!(performance.now() + 300)
  expect(list.scrollTop).toBe(2900)
  expect(seen.away).toBe(false)
  list.scrollHeight = 3400
  useStickToBottom(ref, answered, 'four')
  paint!(performance.now() + 300)
  expect(list.scrollTop).toBe(3100)
})

it('a reader scrolled up keeps the row they read in place when rows above it change height or a row is added above, a scroll still under way is never cut short by it, a new turn of the person takes them to the foot, and an answer card that stopped at the top of the thread is kept there the same way', () => {
  const events = new Map<string, () => void>()
  const sized: (() => void)[] = []
  const changed: ((records: { type: string; target: unknown }[]) => void)[] = []
  let paint: ((now: number) => void) | undefined
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  tokens()
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => { paint = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { paint = undefined })
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { sized.push(callback) } observe = vi.fn(); disconnect = vi.fn() })
  vi.stubGlobal('MutationObserver', class { constructor(callback: (records: { type: string; target: unknown }[]) => void) { changed.push(callback) } observe = vi.fn(); disconnect = vi.fn() })
  type Row = { height: number; isConnected: boolean; matches(selector: string): boolean; getBoundingClientRect(): { top: number; bottom: number } }
  const list = {
    scrollTop: 0, clientHeight: 400, children: [] as Row[], cards: [] as Row[],
    querySelectorAll() { return this.cards },
    get scrollHeight() { return this.children.reduce((sum, row) => sum + row.height, 0) },
    getBoundingClientRect: () => ({ top: 50 }),
    addEventListener: (event: string, callback: () => void) => events.set(event, callback), removeEventListener: vi.fn(),
  }
  const row = (height: number): Row => ({ height, isConnected: true, matches: selector => selector === '.bubble-msg.assistant', getBoundingClientRect() {
    const top = 50 - list.scrollTop + list.children.slice(0, list.children.indexOf(this)).reduce((sum, one) => sum + one.height, 0)
    return { top, bottom: top + this.height }
  } })
  list.children = [row(80), row(80), row(300), row(300), row(300)]
  const ref = { current: list as unknown as HTMLElement }
  const turns = [{ role: 'user' }, { role: 'assistant', streaming: false }]
  useStickToBottom(ref, turns, 'five')
  expect(list.scrollTop).toBe(660)
  list.scrollTop = 300; events.get('scroll')!()
  expect(seen.away).toBe(true)
  const read = list.children[2]!
  const at = read.getBoundingClientRect().top
  list.children[0]!.height = 240
  sized[0]!()
  expect(list.scrollTop).toBe(300)
  events.get('scrollend')!()
  expect(read.getBoundingClientRect().top).toBe(at)
  list.children[1]!.height = 216
  sized[0]!()
  expect(read.getBoundingClientRect().top).toBe(at)
  list.children.unshift(row(120))
  changed[0]!([{ type: 'childList', target: list }])
  expect(read.getBoundingClientRect().top).toBe(at)
  list.children[0]!.height = 60
  useStickToBottom(ref, turns, 'five')
  expect(read.getBoundingClientRect().top).toBe(at)
  paint!(performance.now())
  expect(read.getBoundingClientRect().top).toBe(at)
  expect(seen.away).toBe(true)
  useStickToBottom(ref, [...turns, { role: 'user' }], 'five')
  paint!(performance.now() + 300)
  expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight)

  const card = row(900)
  list.children.push(card)
  list.cards = [card]
  useStickToBottom(ref, [...turns, { role: 'user' }, { role: 'assistant' }], 'five')
  paint!(performance.now() + 600)
  expect(card.getBoundingClientRect().top).toBe(50)
  list.children[1]!.height += 70
  sized[0]!()
  expect(card.getBoundingClientRect().top).toBe(50)
  expect(seen.away).toBe(true)
})

it('a turn the person sends is at the foot in the frame it is drawn, and when the input gave room back the thread sinks into it by a transform over the slow token and by no more than it had scrolled, while a request to go to the foot still glides', () => {
  let paint: ((now: number) => void) | undefined
  const moves: { frames: { transform: string }[]; timing: { duration: number; easing: string } }[] = []
  let reduced = false
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  tokens()
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => { paint = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { paint = undefined })
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  vi.stubGlobal('MutationObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  const list = {
    scrollTop: 0, scrollHeight: 1000, clientHeight: 400, children: [], querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0 }),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    animate: (frames: { transform: string }[], timing: { duration: number; easing: string }) => { moves.push({ frames, timing }) },
  }
  const ref = { current: list as unknown as HTMLElement }
  const turns = [{ role: 'user' }, { role: 'assistant', streaming: false }]
  useStickToBottom(ref, turns, 'six')
  expect(list.scrollTop).toBe(600)
  list.scrollHeight = 1120
  useStickToBottom(ref, [...turns, { role: 'user' }], 'six')
  expect(list.scrollTop).toBe(720)
  expect(paint).toBeUndefined()
  expect(moves).toEqual([])
  list.clientHeight = 328
  useStickToBottom(ref, [...turns, { role: 'user' }], 'six')
  paint!(performance.now() + 300)
  expect(list.scrollTop).toBe(792)
  list.clientHeight = 400; list.scrollHeight = 1260
  useStickToBottom(ref, [...turns, { role: 'user' }, { role: 'user' }], 'six')
  expect(list.scrollTop).toBe(860)
  expect(moves).toEqual([{ frames: [{ transform: 'translateY(-72px)' }, { transform: 'none' }], timing: { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' } }])
  list.scrollTop = 30; list.scrollHeight = 430; list.clientHeight = 300
  useStickToBottom(ref, [...turns, { role: 'user' }, { role: 'user' }], 'six')
  list.clientHeight = 400; list.scrollHeight = 440
  useStickToBottom(ref, [...turns, { role: 'user' }, { role: 'user' }, { role: 'user' }], 'six')
  expect(list.scrollTop).toBe(40)
  expect(moves.at(-1)!.frames[0]).toEqual({ transform: 'translateY(-40px)' })
  reduced = true
  list.clientHeight = 300
  useStickToBottom(ref, [...turns, { role: 'user' }, { role: 'user' }], 'six')
  list.clientHeight = 400; list.scrollHeight = 1400
  useStickToBottom(ref, [...turns, { role: 'user' }, { role: 'user' }, { role: 'user' }, { role: 'user' }], 'six')
  expect(list.scrollTop).toBe(1000)
  expect(moves).toHaveLength(2)
  reduced = false
  list.scrollHeight = 1700
  paint = undefined
  useStickToBottom(ref, [...turns, { role: 'user' }, { role: 'user' }, { role: 'user' }, { role: 'user' }], 'six').toFoot()
  expect(list.scrollTop).toBe(1000)
  paint!(performance.now() + 300)
  expect(list.scrollTop).toBe(1300)
})
