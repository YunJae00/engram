import { describe, expect, it } from 'vitest'
import { createAgentMirror } from '../src/renderer/src/lib/agentMirror.js'

const FRAME = { type: 'agent:frame' as const, data: 'aGk=', width: 1280, height: 800, url: 'https://x.example/one', page: 'first' }

describe('the browser picture outlives the view that showed it', () => {
  it('a new browser page forgets only its own retained picture', () => {
    const mirror = createAgentMirror({ watch: () => {}, ask: async () => ({ on: false }) })
    mirror.handleEvent({ ...FRAME, lane: 'bot-one' })
    mirror.select('browser')
    mirror.handleEvent({ ...FRAME, lane: 'browser' })
    mirror.clearLane('browser')
    expect(mirror.getSnapshot()).toMatchObject({ lane: 'browser', on: false, frame: false })
    expect(mirror.heldFor('browser')).toBeNull()
    expect(mirror.heldFor('bot-one')).not.toBeNull()
  })
  it('says which tab a painted picture shows only when it is the picture last received', () => {
    const mirror = createAgentMirror({ watch: () => {}, ask: async () => ({ on: false }) })
    mirror.handleEvent({ ...FRAME, lane: 'bot-one', data: 'b2xk' })
    expect(mirror.pageOf('bot-one', 'data:image/jpeg;base64,b2xk')).toBe('first')
    mirror.handleEvent({ ...FRAME, lane: 'bot-one', data: 'bmV3', page: 'second' })
    expect(mirror.pageOf('bot-one', 'data:image/jpeg;base64,b2xk')).toBeNull()
    expect(mirror.pageOf('bot-one', 'data:image/jpeg;base64,bmV3')).toBe('second')
    expect(mirror.pageOf('bot-two', 'data:image/jpeg;base64,bmV3')).toBeNull()
  })
  it('holds late frames without letting them replace the selected chat', () => {
    const mirror = createAgentMirror({ watch: () => {}, ask: async () => ({ on: false }) })
    mirror.handleEvent({ ...FRAME, lane: 'bot-one' })
    mirror.select('bot-two')
    mirror.handleEvent({ ...FRAME, lane: 'bot-one', data: 'late' })
    mirror.handleEvent({ type: 'agent:live', on: false, lane: 'bot-one' })
    expect(mirror.getSnapshot()).toMatchObject({ lane: 'bot-two', frame: false })
    mirror.handleEvent({ type: 'agent:live', on: true, lane: 'bot-two' })
    mirror.handleEvent({ ...FRAME, lane: 'bot-two', data: 'current' })
    const painted: string[] = []
    mirror.onFrame((data) => painted.push(data))
    mirror.handleEvent({ ...FRAME, lane: 'bot-one', data: 'later' })
    expect(painted).toEqual(['current'])
    mirror.select('bot-one')
    expect(mirror.getSnapshot()).toMatchObject({ lane: 'bot-one', frame: true })
    expect(mirror.heldFor('bot-one')?.data).toBe('later')
  })

  it('ignores a state request overtaken by a newer lane or live event', async () => {
    let respond!: (state: { on: boolean; lane: string }) => void
    const mirror = createAgentMirror({ watch: () => {}, ask: () => new Promise((resolve) => { respond = resolve }) })
    const asking = mirror.ask()
    mirror.select('bot-two')
    mirror.handleEvent({ type: 'agent:live', on: true, lane: 'bot-two' })
    respond({ on: false, lane: 'bot-one' })
    await asking
    expect(mirror.getSnapshot()).toMatchObject({ lane: 'bot-two', on: true })
  })

  it('keeps a same-lane navigation painted and clears a different lane', () => {
    const mirror = createAgentMirror({ watch: () => {}, ask: async () => ({ on: false }) })
    mirror.handleEvent({ ...FRAME, lane: 'bot-one' })
    mirror.handleEvent({ type: 'agent:live', on: true, lane: 'bot-one', url: 'https://x.example/two' })
    expect(mirror.getSnapshot().frame).toBe(true)
    mirror.handleEvent({ type: 'agent:live', on: true, lane: 'bot-two', url: 'https://x.example/other' })
    expect(mirror.getSnapshot().frame).toBe(false)
  })
  it('asks for frames only while a view is showing them, once for however many', () => {
    const asked: boolean[] = []
    const mirror = createAgentMirror({ watch: (on) => asked.push(on), ask: async () => ({ on: false }) })
    const off = mirror.subscribe(() => {})
    expect(asked).toEqual([])
    mirror.showPixels(true)
    mirror.showPixels(true)
    expect(asked).toEqual([true])
    mirror.showPixels(false)
    expect(asked).toEqual([true])
    mirror.showPixels(false)
    expect(asked).toEqual([true, false])
    off()
  })

  it('keeps the last frame when the window goes, and through a view coming and going', () => {
    const mirror = createAgentMirror({ watch: () => {}, ask: async () => ({ on: false }) })
    const seen: string[] = []
    const off = mirror.subscribe(() => {})
    const stop = mirror.onFrame((data) => seen.push(data))
    mirror.handleEvent(FRAME)
    expect(seen).toEqual(['aGk='])
    expect(mirror.getSnapshot()).toMatchObject({ on: true, frame: true, url: 'https://x.example/one' })
    mirror.handleEvent({ type: 'agent:live', on: false })
    expect(mirror.getSnapshot()).toMatchObject({ on: false, frame: true })
    off()
    stop()
    mirror.subscribe(() => {})
    mirror.onFrame((data) => seen.push(data))
    expect(seen).toEqual(['aGk=', 'aGk='])
    mirror.handleEvent({ type: 'agent:live', on: true, url: 'https://x.example/two' })
    expect(mirror.getSnapshot()).toMatchObject({ on: true, frame: false, url: 'https://x.example/two' })
  })

  it('tells a view only when the window, its address or its shape changes', () => {
    let told = 0
    const mirror = createAgentMirror({ watch: () => {}, ask: async () => ({ on: false }) })
    mirror.subscribe(() => told++)
    mirror.handleEvent(FRAME)
    expect(told).toBe(1)
    mirror.handleEvent({ ...FRAME, data: 'aGkh' })
    mirror.handleEvent({ ...FRAME, data: 'aGki' })
    expect(told).toBe(1)
    mirror.handleEvent({ ...FRAME, url: 'https://x.example/two' })
    expect(told).toBe(2)
  })
})

describe('the open pages of each chat', () => {
  it('keeps tabs per chat, shows only the selected chat\'s, and takes the ones a state request returns', async () => {
    const mirror = createAgentMirror({ watch: () => {}, ask: async () => ({ on: true, lane: 'bot-two', url: 'https://kiln.example', tabs: [{ id: 'k', url: 'https://kiln.example', active: true, loading: true }] }) })
    mirror.select('bot-one')
    mirror.handleEvent({ type: 'agent:tabs', lane: 'bot-one', tabs: [{ id: 'a', url: 'https://loom.example', title: 'Loom', active: true, loading: false }] })
    mirror.handleEvent({ type: 'agent:tabs', lane: 'bot-two', tabs: [{ id: 'b', url: 'https://kiln.example', active: true, loading: false }] })
    expect(mirror.getSnapshot().tabs.map(tab => tab.id)).toEqual(['a'])
    mirror.handleEvent({ type: 'agent:live', on: true, lane: 'bot-one', url: 'https://loom.example' })
    expect(mirror.getSnapshot().tabs.map(tab => tab.id)).toEqual(['a'])
    mirror.select('bot-two')
    expect(mirror.getSnapshot().tabs.map(tab => tab.id)).toEqual(['b'])
    await mirror.ask()
    expect(mirror.getSnapshot().tabs).toEqual([{ id: 'k', url: 'https://kiln.example', active: true, loading: true }])
  })
})
