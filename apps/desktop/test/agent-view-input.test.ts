import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const deps = vi.hoisted(() => ({
  active: 'bot-one', pages: new Map<string, unknown>(),
  broadcast: vi.fn(), preview: vi.fn(), input: vi.fn(),
}))
vi.mock('../src/main/agent-browser.js', () => ({
  activeLaneName: () => deps.active,
  setActiveLane: (lane: string) => { deps.active = lane },
  lanePage: (lane: string) => deps.pages.get(lane),
  ensureAgentPage: async (lane: string) => deps.pages.get(lane),
  laneOf: (page: unknown) => [...deps.pages].find(([, held]) => held === page)?.[0],
  resetLane: vi.fn(async () => undefined),
  tabId: (page: unknown) => `tab-${[...deps.pages].find(([, held]) => held === page)?.[0]}`,
}))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: deps.broadcast }))
vi.mock('../src/main/page-actions.js', () => ({ setPointerSink: vi.fn() }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('../src/main/page-preview.js', () => ({
  withPreviewInput: deps.input,
  captureSharpFrame: vi.fn(async () => ({ data: 'frame', width: 1280, height: 860 })),
  startPagePreview: deps.preview,
}))

function fixture(lane: string) {
  const cdp = { send: vi.fn(async () => undefined), detach: vi.fn(async () => undefined) }
  const page = Object.assign(new EventEmitter(), {
    context: () => ({ newCDPSession: async () => cdp }), isClosed: () => false,
    viewportSize: () => ({ width: 1280, height: 860 }), url: () => `https://${lane}.example`,
    goto: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => undefined),
  })
  deps.pages.set(lane, page)
  return { page, cdp }
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  deps.input.mockImplementation(async (_page: unknown, input: () => Promise<unknown>) => input())
  deps.pages.clear()
  deps.active = 'bot-one'
})

describe('browser view handoffs', () => {
  it('drops input queued behind a capture when the selected chat changes', async () => {
    const first = fixture('bot-one')
    fixture('bot-two')
    let resume!: () => Promise<void>
    deps.input.mockImplementation((_page: unknown, input: () => Promise<void>) => new Promise<void>(resolve => {
      resume = async () => { await input(); resolve() }
    }))
    const view = await import('../src/main/agent-view.js')
    await view.lookAtLane('bot-one')
    const pending = view.agentViewInput({ kind: 'text', text: 'Do not type into the old chat' }, 'bot-one')
    await vi.waitFor(() => expect(resume).toBeTypeOf('function'))
    await view.lookAtLane('bot-two')
    await resume()
    await pending
    expect(first.cdp.send).not.toHaveBeenCalled()
  })
  it('delivers input sent right after a chat switch to the new chat once its view is attached', async () => {
    fixture('bot-one')
    const second = fixture('bot-two')
    let attach!: () => void
    const attached = new Promise<void>(resolve => { attach = resolve })
    second.page.context = () => ({ newCDPSession: async () => { await attached; return second.cdp } })
    const view = await import('../src/main/agent-view.js')
    await view.lookAtLane('bot-one')
    const switching = view.lookAtLane('bot-two')
    const click = view.agentViewInput({ kind: 'mouse', type: 'pressed', x: 0.5, y: 0.2, button: 'left', clicks: 1 }, 'bot-two')
    const typed = view.agentViewInput({ kind: 'text', text: 'second' }, 'bot-two')
    attach()
    await Promise.all([switching, click, typed])
    expect(second.cdp.send.mock.calls.map(call => call[0])).toEqual(['Input.dispatchMouseEvent', 'Input.insertText'])
    expect(second.cdp.send).toHaveBeenLastCalledWith('Input.insertText', { text: 'second' })
  })

  it('reports a failed navigation without discarding the existing page or its mirror', async () => {
    const first = fixture('bot-one'), second = fixture('bot-two')
    const failure = new Error('page.goto: net::ERR_CONNECTION_REFUSED')
    first.page.goto.mockRejectedValueOnce(failure)
    const view = await import('../src/main/agent-view.js')
    await view.lookAtLane('bot-one')
    const before = view.agentViewState()

    await expect(view.agentViewGo('http://127.0.0.1:1/', 'bot-one')).rejects.toBe(failure)

    expect(first.page.goto).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:1/', { waitUntil: 'domcontentloaded', timeout: 30000 })
    expect(second.page.goto).not.toHaveBeenCalled()
    expect(deps.pages.get('bot-one')).toBe(first.page)
    expect(view.agentViewState()).toEqual(before)
    expect(first.cdp.detach).not.toHaveBeenCalled()
  })

  it('returns after the requested lane loads its document', async () => {
    const first = fixture('bot-one'), second = fixture('bot-two')
    const view = await import('../src/main/agent-view.js')
    await expect(view.agentViewGo('https://example.com/', 'bot-two')).resolves.toBeUndefined()
    expect(first.page.goto).not.toHaveBeenCalled()
    expect(second.page.goto).toHaveBeenCalledExactlyOnceWith('https://example.com/', { waitUntil: 'domcontentloaded', timeout: 30000 })
  })

  it('drops keyboard and wheel input from a chat that is no longer selected', async () => {
    const first = fixture('bot-one'), second = fixture('bot-two')
    const view = await import('../src/main/agent-view.js')
    await view.lookAtLane('bot-one')
    await view.agentViewInput({ kind: 'text', text: 'first' }, 'bot-one')
    expect(first.cdp.send).toHaveBeenCalledWith('Input.insertText', { text: 'first' })
    await view.lookAtLane('bot-two')
    await view.agentViewInput({ kind: 'text', text: 'stale' }, 'bot-one')
    await view.agentViewInput({ kind: 'mouse', type: 'wheel', x: 0.5, y: 0.5, deltaY: 100 }, 'bot-one')
    expect(second.cdp.send).not.toHaveBeenCalled()
    await view.agentViewInput({ kind: 'text', text: '한글' }, 'bot-two')
    expect(second.cdp.send).toHaveBeenCalledExactlyOnceWith('Input.insertText', { text: '한글' })
  })

  it('releases a superseded startup without replacing the current stream lease', async () => {
    fixture('bot-one')
    const starts: ((stop: () => void) => void)[] = []
    deps.preview.mockImplementation(() => new Promise((resolve) => starts.push(resolve)))
    const view = await import('../src/main/agent-view.js')
    await view.lookAtLane('bot-one')
    const opening = view.watchAgentView(true)
    await view.watchAgentView(false)
    const reopening = view.watchAgentView(true)
    const oldStop = vi.fn(), currentStop = vi.fn()
    starts[1]!(currentStop)
    await reopening
    starts[0]!(oldStop)
    await opening
    expect(oldStop).toHaveBeenCalledOnce()
    expect(currentStop).not.toHaveBeenCalled()
    await view.watchAgentView(false)
    expect(currentStop).toHaveBeenCalledOnce()
  })

  it('maps input against the current viewport rather than a stale mirrored frame', async () => {
    const { page, cdp } = fixture('bot-one')
    const view = await import('../src/main/agent-view.js')
    await view.lookAtLane('bot-one')
    vi.spyOn(page, 'viewportSize').mockReturnValue({ width: 696, height: 768 })
    await view.agentViewInput({ kind: 'mouse', type: 'wheel', x: 0.5, y: 0.5, deltaY: 4000 }, 'bot-one')
    expect(cdp.send).toHaveBeenCalledTimes(2)
    expect(cdp.send).toHaveBeenNthCalledWith(1, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 348, y: 384, modifiers: 0 })
    expect(cdp.send).toHaveBeenNthCalledWith(2, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: 348, y: 384, button: 'none', clickCount: 0, modifiers: 0, deltaX: 0, deltaY: 4000 })
    expect(view.takenLanes()).toEqual([])
  })

  it('waits for painting before a wheel and drops it if the chat changes meanwhile', async () => {
    const { page, cdp } = fixture('bot-one')
    fixture('bot-two')
    let painted!: () => void
    page.evaluate.mockImplementationOnce(() => new Promise<void>(resolve => { painted = resolve }))
    const view = await import('../src/main/agent-view.js')
    await view.lookAtLane('bot-one')
    const input = view.agentViewInput({ kind: 'mouse', type: 'wheel', x: 0.5, y: 0.5, deltaY: 4000 }, 'bot-one')
    await vi.waitFor(() => expect(painted).toBeTypeOf('function'))
    expect(cdp.send).toHaveBeenCalledTimes(1)
    await view.lookAtLane('bot-two')
    painted()
    await input
    expect(cdp.send.mock.calls.some(call => call[1]?.type === 'mouseWheel')).toBe(false)
  })

  it('refreshes the lossless frame after wheel input without waiting for a screencast event', async () => {
    fixture('bot-one')
    const view = await import('../src/main/agent-view.js')
    await view.lookAtLane('bot-one')
    await vi.waitFor(() => expect(deps.broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'agent:frame' })))
    deps.broadcast.mockClear()
    await view.agentViewInput({ kind: 'mouse', type: 'wheel', x: 0.5, y: 0.5, deltaY: 4000 }, 'bot-one')
    expect(deps.broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'agent:frame', data: 'frame', lane: 'bot-one', page: 'tab-bot-one' }))
  })

  it('a key or click into the page puts that lane in the person\'s hands until hand-back; a wheel does not, and other lanes stay free', async () => {
    fixture('bot-one')
    fixture('bot-two')
    const view = await import('../src/main/agent-view.js')
    await view.lookAtLane('bot-one')
    await view.agentViewInput({ kind: 'mouse', type: 'wheel', x: 0.5, y: 0.5, deltaY: 40 }, 'bot-one')
    expect(view.handedBack('bot-one')).toBeNull()
    await view.agentViewInput({ kind: 'mouse', type: 'pressed', x: 0.5, y: 0.5, button: 'left', clicks: 1 }, 'bot-one')
    await view.agentViewInput({ kind: 'key', type: 'down', key: 'a', code: 'KeyA', keyCode: 65, text: 'a' }, 'bot-one')
    expect(view.takenLanes()).toEqual(['bot-one'])
    expect(view.handedBack('bot-two')).toBeNull()
    expect(deps.broadcast.mock.calls.filter(([event]) => event.type === 'agent:taken')).toEqual([[{ type: 'agent:taken', lanes: ['bot-one'] }]])
    const back = view.handedBack('bot-one')
    let returned = false
    void back!.then(() => { returned = true })
    await Promise.resolve()
    expect(returned).toBe(false)
    view.handBack('bot-one')
    await back
    expect(returned).toBe(true)
    expect(view.takenLanes()).toEqual([])
    expect(deps.broadcast).toHaveBeenLastCalledWith({ type: 'agent:taken', lanes: [] })
    view.takeOver('bot-two')
    await view.resetLaneView('bot-two')
    expect(view.takenLanes()).toEqual([])
  })
})
