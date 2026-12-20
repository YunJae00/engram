import { beforeEach, describe, expect, it, vi } from 'vitest'
import { agentCourier as courierWith, type CourierDeps } from '../src/main/agent-courier.js'
import { handOn, pressOn, pressPoint, scrollPage } from '../src/main/page-actions.js'
import { readWhenReady } from '../src/main/page-ready.js'

const browser = vi.hoisted(() => ({
  ensureAgentPage: vi.fn(),
  agentPage: vi.fn(),
  readAgentPage: vi.fn(),
  armIdleClose: vi.fn(),
  lanePage: vi.fn(),
  laneLastUrl: vi.fn(),
  shown: { visible: true },
}))

vi.mock('../src/main/agent-browser.js', () => ({
  ...browser,
  DEFAULT_LANE: 'default',
  NAV_TIMEOUT_MS: 15000,
  agentAbortable: <T>(work: Promise<T>) => work,
  readOnLane: <T>(lane: string, _signal: AbortSignal | undefined, work: (tab: () => Promise<unknown>, visible: boolean) => Promise<T>) => work(() => browser.ensureAgentPage(lane), browser.shown.visible),
}))
vi.mock('../src/main/page-actions.js', () => ({
  handOn: vi.fn(async (page: { hand: unknown }) => ({ hand: page.hand })),
  chooseOption: vi.fn(), hoverOn: vi.fn(), pressKey: vi.fn(), pressOn: vi.fn(),
  pressPoint: vi.fn(), scrollPage: vi.fn(), typeText: vi.fn(),
}))
vi.mock('../src/main/page-reveal.js', () => ({ revealText: vi.fn() }))
vi.mock('../src/main/page-mask.js', () => ({ maskSecrets: vi.fn() }))
vi.mock('../src/main/page-ready.js', () => ({ readWhenReady: vi.fn() }))

const offline = { fetch: () => Promise.reject(new Error('offline')), follow: async () => null }
const agentCourier = (deps: Partial<CourierDeps> = {}) => courierWith({ network: offline, handedBack: () => null, ...deps })

function fixture() {
  const click = vi.fn().mockResolvedValue(undefined)
  const fill = vi.fn().mockResolvedValue(undefined)
  return {
    click,
    fill,
    page: {
      hand: { click, fill },
      waitForTimeout: vi.fn().mockResolvedValue(undefined),
    },
  }
}

describe('courier legacy action lanes', () => {
  it('does not read a new blank tab as though it were the closed task page', async () => {
    browser.lanePage.mockReturnValue(null)
    browser.laneLastUrl.mockReturnValueOnce('https://example.test/report')
    await expect(agentCourier({ lane: 'bot-report' }).readOpen!()).rejects.toThrow('Use open_page')
    expect(browser.ensureAgentPage).not.toHaveBeenCalled()
    expect(browser.laneLastUrl).toHaveBeenCalledWith('bot-report')
  })
  it.each([true, false])('keeps a press pending through approval and never dispatches a canceled queued click (external: %s)', async (awaitCompletion) => {
    vi.useFakeTimers()
    try {
      browser.ensureAgentPage.mockResolvedValue({ url: () => 'https://external-fixture.test' })
      let finish!: (value: { ok: boolean }) => void
      vi.mocked(pressPoint).mockImplementation(() => new Promise(resolve => { finish = resolve }))
      const courier = agentCourier({ lane: 'external', awaitCompletion })
      const first = courier.pressPoint!(0.2, 0.3)
      await vi.advanceTimersByTimeAsync(1)
      const controller = new AbortController()
      const second = courier.pressPoint!(0.4, 0.5, controller.signal)
      const rejected = expect(second).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(46000)
      expect(pressPoint).toHaveBeenCalledTimes(1)
      controller.abort()
      finish({ ok: true })
      expect(await first).toEqual({ ok: true })
      await rejected
      expect(pressPoint).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
  beforeEach(() => {
    vi.clearAllMocks()
    browser.readAgentPage.mockResolvedValue({ wall: undefined })
  })

  it('keeps concurrent typing and clicking inside their respective chat pages', async () => {
    const first = fixture()
    const second = fixture()
    const fallback = fixture()
    const pages = new Map([
      ['bot-first', first.page], ['bot-second', second.page], ['default', fallback.page],
    ])
    browser.ensureAgentPage.mockImplementation(async (lane: string) => pages.get(lane))
    browser.agentPage.mockImplementation(async (_signal: AbortSignal | undefined, lane = 'default') => pages.get(lane))
    const firstCourier = agentCourier({ lane: 'bot-first' })
    const secondCourier = agentCourier({ lane: 'bot-second' })
    const firstSignal = new AbortController().signal
    const secondSignal = new AbortController().signal

    expect(await Promise.all([
      firstCourier.typeInto!('First field', 'First value', firstSignal),
      secondCourier.typeInto!('Second field', 'Second value', secondSignal),
      firstCourier.clickOn!('First button', firstSignal),
      secondCourier.clickOn!('Second button', secondSignal),
    ])).toEqual([{ ok: true }, { ok: true }, { ok: true }, { ok: true }])

    expect(handOn).toHaveBeenCalledWith(first.page, 'First field', firstSignal, undefined)
    expect(first.fill).toHaveBeenCalledExactlyOnceWith('First value', { timeout: 3000 })
    expect(handOn).toHaveBeenCalledWith(first.page, 'First button', firstSignal, undefined)
    expect(first.click).toHaveBeenCalledTimes(1)
    expect(handOn).toHaveBeenCalledWith(second.page, 'Second field', secondSignal, undefined)
    expect(second.fill).toHaveBeenCalledExactlyOnceWith('Second value', { timeout: 3000 })
    expect(handOn).toHaveBeenCalledWith(second.page, 'Second button', secondSignal, undefined)
    expect(second.click).toHaveBeenCalledTimes(1)
    expect(fallback.fill).not.toHaveBeenCalled()
    expect(fallback.click).not.toHaveBeenCalled()
    expect(browser.agentPage).toHaveBeenCalledWith(firstSignal, 'bot-first')
    expect(browser.agentPage).toHaveBeenCalledWith(secondSignal, 'bot-second')
    expect(browser.agentPage).toHaveBeenCalledTimes(4)
  })

  it('uses the default page when the courier has no explicit lane', async () => {
    const fallback = fixture()
    browser.ensureAgentPage.mockResolvedValue(fallback.page)
    browser.agentPage.mockResolvedValue(fallback.page)
    const courier = agentCourier()
    const signal = new AbortController().signal

    expect(await courier.typeInto!('Field', 'Value', signal)).toEqual({ ok: true })
    expect(await courier.clickOn!('Continue', signal)).toEqual({ ok: true })

    expect(browser.ensureAgentPage).toHaveBeenCalledWith('default')
    expect(browser.agentPage).toHaveBeenNthCalledWith(1, signal, 'default')
    expect(browser.agentPage).toHaveBeenNthCalledWith(2, signal, 'default')
    expect(fallback.fill).toHaveBeenCalledExactlyOnceWith('Value', { timeout: 3000 })
    expect(fallback.click).toHaveBeenCalledTimes(1)
  })
})

describe('courier new controls', () => {
  const url = 'https://example.test/form'
  const initial = { url, title: 'Form', text: 'Form', controls: ['#1 [button] Menu', '#2 [link] Help'] }
  const opened = { ...initial, controls: [...initial.controls, '#3 [option] Reports'] }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readWhenReady).mockReset()
    browser.laneLastUrl.mockReturnValue(undefined)
    browser.ensureAgentPage.mockResolvedValue({ goto: vi.fn().mockResolvedValue(undefined), url: () => 'https://example.test/form' })
  })

  it.each(['open', 'read'] as const)('shares the first open_page baseline with later %s readings', async (next) => {
    vi.mocked(readWhenReady).mockResolvedValueOnce(initial).mockResolvedValueOnce(opened).mockResolvedValueOnce(opened)
    const courier = agentCourier()
    expect((await courier.fetchPage(url)).controls).toEqual(initial.controls)
    const result = await (next === 'open' ? courier.fetchPage(url) : courier.readOpen!())
    expect(result.controls).toEqual([...initial.controls, '#3 [option] Reports [new]'])
    expect((await courier.readOpen!()).controls).toEqual(opened.controls)
  })

  it('resets the baseline across paths and readings without controls', async () => {
    const other = { ...opened, url: 'https://example.test/other' }
    const restored = { ...other, controls: [...other.controls, '#4 [option] Settings'] }
    vi.mocked(readWhenReady)
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(other)
      .mockResolvedValueOnce({ ...other, controls: [] })
      .mockResolvedValueOnce(restored)
    const courier = agentCourier()
    await courier.fetchPage(url)
    expect((await courier.readOpen!()).controls).toEqual(opened.controls)
    await courier.readOpen!()
    expect((await courier.readOpen!()).controls).toEqual(restored.controls)
  })

  it('reads a link the tab turns into a download, or that answers with a file, without the tab, and a same-page open through the tab', async () => {
    const file = 'https://ferry.example/timetable.zip'
    const fetch = vi.fn(async () => new Response('x', { headers: { 'content-type': 'application/zip' } }))
    const courier = agentCourier({ network: { ...offline, fetch } })
    browser.ensureAgentPage.mockResolvedValue({ goto: vi.fn().mockRejectedValue(new Error('page.goto: Download is starting')), url: () => url })
    expect((await courier.fetchPage(file)).text).toMatch(/file of type application\/zip/)
    browser.ensureAgentPage.mockResolvedValue({ goto: vi.fn().mockResolvedValue({ headers: () => ({ 'content-type': 'application/zip' }), status: () => 200 }), url: () => url })
    expect((await courier.fetchPage(file)).text).toMatch(/file of type application\/zip/)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(readWhenReady).not.toHaveBeenCalled()
    browser.ensureAgentPage.mockResolvedValue({ goto: vi.fn().mockResolvedValue(null), url: () => url })
    vi.mocked(readWhenReady).mockResolvedValueOnce(initial)
    expect((await courier.fetchPage(`${url}#reports`)).text).toBe('Form')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('a page read on a background tab lists no controls to press and leaves the shown tab baseline as it was', async () => {
    vi.mocked(readWhenReady).mockResolvedValueOnce(initial).mockResolvedValueOnce({ ...opened, url: 'https://example.test/fares' }).mockResolvedValueOnce(opened)
    const courier = agentCourier({ lane: 'bot-fares' })
    await courier.fetchPage(url)
    browser.shown.visible = false
    try {
      const behind = await courier.fetchPage('https://example.test/fares')
      expect(behind.text).toBe('Form')
      expect(behind.controls).toEqual([])
    } finally { browser.shown.visible = true }
    expect((await courier.readOpen!()).controls).toEqual([...initial.controls, '#3 [option] Reports [new]'])
  })

  it('keeps each courier baseline separate', async () => {
    vi.mocked(readWhenReady).mockResolvedValueOnce(initial).mockResolvedValueOnce(opened).mockResolvedValueOnce(opened)
    const first = agentCourier({ lane: 'first' })
    const second = agentCourier({ lane: 'second' })
    await first.fetchPage(url)
    expect((await second.readOpen!()).controls).toEqual(opened.controls)
    expect((await first.readOpen!()).controls).toEqual([...initial.controls, '#3 [option] Reports [new]'])
  })

  it('gives up on a press the page swallows, but not while the person is deciding whether it may go', async () => {
    vi.useFakeTimers()
    try {
      browser.lanePage.mockReturnValue({})
      browser.ensureAgentPage.mockResolvedValue({ url: () => 'https://hang.test/a' })
      vi.mocked(pressOn).mockImplementationOnce(() => new Promise(() => undefined))
      const swallowed = agentCourier({ lane: 'bot-hang' }).press!('Accept')
      await vi.advanceTimersByTimeAsync(46_000)
      await expect(swallowed).resolves.toEqual({ ok: false, error: 'the page did not answer that in time' })
      let answer!: (said: 'approve') => void
      const ask = vi.fn(() => new Promise<'approve'>((resolve) => { answer = resolve }))
      vi.mocked(pressOn).mockImplementationOnce(async (_page, _target, _signal, asked) => { await asked!({ words: 'Pay', url: 'https://pay.test' }); return { ok: true } })
      browser.ensureAgentPage.mockResolvedValue({ url: () => 'https://pay.test/b' })
      const decided = agentCourier({ lane: 'bot-pay', askBeforePress: ask }).press!('Pay')
      await vi.advanceTimersByTimeAsync(120_000)
      answer('approve')
      await expect(decided).resolves.toEqual({ ok: true })
    } finally {
      vi.useRealTimers()
    }
  })
})

it('isolates site queues by conversation and expires a blocked queued action without dispatching it later', async () => {
  vi.useFakeTimers()
  try {
    browser.ensureAgentPage.mockResolvedValue({ url: () => 'https://same-site.test' })
    let finish!: (value: { ok: boolean }) => void
    vi.mocked(pressPoint).mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue({ ok: true })
    const first = agentCourier({ lane: 'stuck-site', awaitCompletion: true })
    const second = agentCourier({ lane: 'other-site', awaitCompletion: true })
    const blocked = first.pressPoint!(0.1, 0.1)
    await vi.advanceTimersByTimeAsync(0)
    expect(await second.pressPoint!(0.2, 0.2)).toEqual({ ok: true })
    const queued = first.pressPoint!(0.3, 0.3)
    const rejected = expect(queued).rejects.toThrow('within 30 seconds')
    await vi.advanceTimersByTimeAsync(30_001)
    await rejected
    finish({ ok: true })
    await blocked
    await vi.advanceTimersByTimeAsync(0)
    expect(pressPoint).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

describe('a page the person took over', () => {
  beforeEach(() => { vi.clearAllMocks() })
  it('waits on the held lane until it is handed back, however still the hands are, while another lane keeps working', async () => {
    vi.useFakeTimers()
    try {
      browser.ensureAgentPage.mockResolvedValue({ url: () => 'https://form-fixture.test' })
      vi.mocked(scrollPage).mockResolvedValue({ ok: true })
      let release!: () => void
      const back = new Promise<void>(resolve => { release = resolve })
      const phases: string[] = []
      const handedBack = (lane: string) => lane === 'bot-held' ? back : null
      const held = agentCourier({ lane: 'bot-held', handedBack, onAside: phase => phases.push(phase) }).scroll!('down')
      const free = agentCourier({ lane: 'bot-free', handedBack }).scroll!('down')
      expect(await free).toEqual({ ok: true })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(scrollPage).toHaveBeenCalledTimes(1)
      expect(phases).toEqual(['aside'])
      release()
      expect(await held).toEqual({ ok: true })
      expect(scrollPage).toHaveBeenCalledTimes(2)
      expect(phases).toEqual(['aside', 'resume'])
    } finally { vi.useRealTimers() }
  })
  it('at the cap does nothing on the page and returns one refusal saying the person still holds it', async () => {
    vi.useFakeTimers()
    try {
      browser.ensureAgentPage.mockResolvedValue({ url: () => 'https://form-fixture.test' })
      const phases: string[] = []
      const courier = agentCourier({ lane: 'bot-held', handedBack: () => new Promise<void>(() => {}), onAside: phase => phases.push(phase) })
      const typing = expect(courier.typeText!('name', 'Haneul', false)).rejects.toThrow('until they hand it back')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await typing
      expect(phases).toEqual(['aside'])
      expect(browser.ensureAgentPage).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
  it('a stop while waiting ends the wait without touching the page', async () => {
    browser.ensureAgentPage.mockResolvedValue({ url: () => 'https://form-fixture.test' })
    const controller = new AbortController()
    const clicking = expect(agentCourier({ lane: 'bot-held', handedBack: () => new Promise<void>(() => {}) }).clickOn!('Send', controller.signal)).rejects.toThrow('stopped')
    controller.abort()
    await clicking
    expect(browser.ensureAgentPage).not.toHaveBeenCalled()
  })
})
