import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ask } from '../src/main/page-actions.js'

const deps = vi.hoisted(() => ({ broadcast: vi.fn() }))
vi.mock('../src/main/agent-browser.js', async () => {
  const real = await vi.importActual<typeof import('../src/main/agent-browser.js')>('../src/main/agent-browser.js')
  return { agentAbortable: real.agentAbortable, activeLaneName: () => 'bot-one', setActiveLane: vi.fn(), lanePage: () => undefined, ensureAgentPage: async () => undefined, laneOf: () => undefined, resetLane: vi.fn(async () => undefined), tabId: () => 'tab' }
})
vi.mock('../src/main/engine-health.js', () => ({ broadcast: deps.broadcast }))
vi.mock('../src/main/page-actions.js', () => ({ setPointerSink: vi.fn() }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('../src/main/page-preview.js', () => ({ withPreviewInput: vi.fn(), captureSharpFrame: vi.fn(), startPagePreview: vi.fn() }))

const lane = 'bot-room-7@bot-two'
type Answer = Awaited<ReturnType<Ask>>

async function setup() {
  const view = await import('../src/main/agent-view.js')
  const { signInFor } = await import('../src/main/page-sign-in.js')
  const { signInCard, signInChannel } = await import('../src/shared/place.js')
  const cards: { channel: string; words: string; url: string }[] = []
  let decide: (answer: Answer) => void = () => undefined
  const askFor = (channel: string, confirm: Ask): Ask => (async (what: { words: string; url: string }) => {
    cards.push({ channel, ...what })
    const said = await new Promise<Answer>(resolve => { decide = resolve })
    return said === 'approve' ? confirm(what) : said
  }) as Ask
  return { view, signIn: signInFor(lane, askFor), cards, decide: (answer: Answer) => decide(answer), signInCard, signInChannel }
}

beforeEach(() => { vi.resetModules(); vi.clearAllMocks() })

describe('a sign-in only the person can do', () => {
  it('raises one card naming the site, opens the page into the person\'s hands, and carries on only at 다 했어요', async () => {
    const { view, signIn, cards, decide, signInCard, signInChannel } = await setup()
    let done: boolean | undefined
    const call = signIn('https://members.shop.example/login?next=/orders', new AbortController().signal).then(said => { done = said })
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    expect(cards[0]).toEqual({ channel: lane, words: 'members.shop.example', url: signInCard(lane) })
    expect(signInChannel(cards[0]!.url)).toBe(lane)
    expect(view.takenLanes()).toEqual([])
    decide('approve')
    await vi.waitFor(() => expect(view.takenLanes()).toEqual([lane]))
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(done).toBeUndefined()
    view.handBack(lane)
    await call
    expect(done).toBe(true)
    expect(cards).toHaveLength(1)
    expect(view.takenLanes()).toEqual([])
  })

  it.each(['cancel', 'later'] as const)('a card that ends with %s gives the refusal back and leaves the page alone', async answer => {
    const { view, signIn, cards, decide } = await setup()
    const call = signIn('https://members.shop.example/login', new AbortController().signal)
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    decide(answer)
    expect(await call).toBe(false)
    expect(view.takenLanes()).toEqual([])
  })

  it('a stop while the person holds the page ends the wait', async () => {
    const { view, signIn, cards, decide } = await setup()
    const stop = new AbortController()
    const call = signIn('https://members.shop.example/login', stop.signal)
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    decide('approve')
    await vi.waitFor(() => expect(view.takenLanes()).toEqual([lane]))
    stop.abort()
    await expect(call).rejects.toThrow()
  })

  it('with no job to hold a card the wall is refused without asking', async () => {
    const { signInFor } = await import('../src/main/page-sign-in.js')
    expect(await signInFor(lane, () => undefined)('https://members.shop.example/login')).toBe(false)
  })
})
