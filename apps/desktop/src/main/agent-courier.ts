import { heldForPerson, markNewControls, typedFor, type PageMove, type WebCourier, type WebPage } from 'core'
import { armIdleClose, agentAbortable as withAbort, DEFAULT_LANE, ensureAgentPage, laneLastUrl, lanePage, NAV_TIMEOUT_MS, readOnLane, readPage } from './agent-browser.js'
import { routineDriver } from './routine-driver.js'
import { chooseOption, hoverOn, pressKey, pressOn, pressPoint, scrollPage, typeText, type Ask } from './page-actions.js'
import { revealText } from './page-reveal.js'
import { maskSecrets } from './page-mask.js'
import { readWhenReady } from './page-ready.js'
import { flog } from './flog.js'
import { fetchPlainPage, tabOrPlain } from './plain-page.js'

const SLOW_OPEN_MS = 5_000
const NEW_PAGE_MS = 50

const HAND_BUDGET_MS = 45_000
function withinBudget(work: Promise<PageMove>, awaitCompletion = false, held?: () => Promise<unknown> | null): Promise<PageMove> {
  if (awaitCompletion) return work
  let timer: ReturnType<typeof setTimeout> | undefined
  let settled = false
  return new Promise<PageMove>((resolve, reject) => {
    const arm = (): void => {
      if (settled) return
      timer = setTimeout(() => {
        const waiting = held?.()
        if (waiting) void waiting.then(arm, arm)
        else resolve({ ok: false, error: 'the page did not answer that in time' })
      }, HAND_BUDGET_MS).unref()
    }
    arm()
    work.then(resolve, reject)
  }).finally(() => { settled = true; clearTimeout(timer) })
}

const hostTurns = new Map<string, Promise<unknown>>()
async function inTurnOn(lane: string, url: string, work: () => Promise<PageMove>, signal?: AbortSignal): Promise<PageMove> {
  signal?.throwIfAborted()
  let host: string
  try { host = new URL(url).host } catch { return work() }
  const key = JSON.stringify([lane, host])
  const before = hostTurns.get(key) ?? Promise.resolve()
  let expired = false, timer: ReturnType<typeof setTimeout> | undefined
  let cancel: () => void = () => {}
  const waiting = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { expired = true; reject(new Error('This conversation is still using this site. The queued action did not start within 30 seconds. Read the page before trying again.')) }, 30_000)
    cancel = () => { expired = true; reject(signal?.reason ?? new Error('canceled')) }
    signal?.addEventListener('abort', cancel, { once: true })
  })
  const run = () => {
    clearTimeout(timer)
    signal?.throwIfAborted()
    if (expired) throw new Error('The queued browser action expired without running.')
    return work()
  }
  const mine = before.then(run, run)
  const tail = mine.catch(() => undefined).finally(() => { if (hostTurns.get(key) === tail) hostTurns.delete(key) })
  hostTurns.set(key, tail)
  try { return await Promise.race([mine, waiting]) }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel) }
}

const ASIDE_AT_MOST_MS = 5 * 60_000

async function stepAside(back: Promise<void> | null, signal: AbortSignal | undefined, say?: (phase: 'aside' | 'resume') => void): Promise<void> {
  if (!back) return
  signal?.throwIfAborted()
  say?.('aside')
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop: () => void = () => {}
  const outcome = await new Promise<'back' | 'cap' | 'stop'>(resolve => {
    timer = setTimeout(() => resolve('cap'), ASIDE_AT_MOST_MS)
    stop = () => resolve('stop')
    signal?.addEventListener('abort', stop, { once: true })
    void back.then(() => resolve('back'))
  })
  clearTimeout(timer)
  signal?.removeEventListener('abort', stop)
  if (outcome === 'stop') throw new Error('stopped')
  if (outcome === 'cap') throw new Error('The person has held this page for 5 minutes. Nothing was done on it; it stays theirs until they hand it back.')
  say?.('resume')
}

export interface WebNetwork {
  fetch(url: string, init: RequestInit): Promise<Response>
  follow(url: string, signal?: AbortSignal): Promise<string | null>
}

export interface CourierDeps {
  network: WebNetwork
  handedBack(lane: string): Promise<void> | null
  askBeforePress?: Ask
  lane?: string
  awaitCompletion?: boolean
  onLook?: (url: string, covered: number) => void
  onAside?: (phase: 'aside' | 'resume') => void
}

export function agentCourier(deps: CourierDeps): WebCourier {
  const ask = deps.askBeforePress
  const lane = deps.lane ?? DEFAULT_LANE
  const ensurePage = () => ensureAgentPage(lane)
  const aside = (signal?: AbortSignal) => stepAside(deps.handedBack(lane), signal, deps.onAside)
  let seen: { at: string; names: Set<string> } | null = null
  const placeOf = (url: string) => { try { const parsed = new URL(url); return parsed.origin + parsed.pathname } catch { return url } }
  const markReading = (read: WebPage): WebPage => {
    if (!read.controls?.length) { seen = null; return read }
    const at = placeOf(read.url)
    const marked = markNewControls(read.controls, seen?.at === at ? seen.names : undefined)
    seen = { at, names: marked.names }
    return { ...read, controls: marked.controls }
  }
  return {
    async readOpen(signal) {
      if (!lanePage(lane) && laneLastUrl(lane))
        throw new Error('This conversation\'s browser has closed. Use open_page to reopen the relevant address, then read_open_page. Do not treat a new blank tab as the previous page or switch to computer use because it closed.')
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      return markReading(await withAbort(readWhenReady(page, reading => readPage(page, reading), signal), signal))
    },
    async typeInto(field, text, signal) {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      const done = await routineDriver(lane).type({ text: field }, text, signal)
      void page
      return { ok: 'wall' in done ? done.acted : done.ok }
    },
    async clickOn(target, signal) {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      const done = await routineDriver(lane).click({ text: target }, signal)
      void page
      return { ok: 'wall' in done ? done.acted : done.ok }
    },
    async press(target, signal) {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      let asking: Promise<unknown> | null = null
      const held: typeof ask = ask && Object.assign((what: Parameters<typeof ask>[0]) => { const answer = ask(what); asking = answer; return answer.finally(() => { asking = null }) }, ask.reading ? { reading: ask.reading } : {})
      return inTurnOn(lane, page.url(), () => withinBudget(pressOn(page, target, signal, held, () => heldForPerson(lane, page.url())), deps.awaitCompletion, () => asking), signal)
    },
    async typeText(target, text, enter, signal, reader = 'app') {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      const move = await inTurnOn(lane, page.url(), () => withinBudget(typeText(page, target, text, enter, signal, reader), deps.awaitCompletion), signal)
      if (move.ok) typedFor(lane, page.url(), reader, target)
      return move
    },
    async choose(target, option, signal) {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      return inTurnOn(lane, page.url(), () => withinBudget(chooseOption(page, target, option, signal, ask, () => heldForPerson(lane, page.url())), deps.awaitCompletion), signal)
    },
    async scroll(to, signal) {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      return withinBudget(scrollPage(page, to, signal), deps.awaitCompletion)
    },
    async hover(target, signal) {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      return withinBudget(hoverOn(page, target, signal), deps.awaitCompletion)
    },
    async pressKey(key, signal) {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      return withinBudget(pressKey(page, key, signal, ask, () => heldForPerson(lane, page.url())), deps.awaitCompletion)
    },
    async reveal(word, signal) {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      return withinBudget(revealText(page, word), deps.awaitCompletion)
    },
    async pressPoint(x, y, signal) {
      await aside(signal)
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      return inTurnOn(lane, page.url(), () => pressPoint(page, x, y, ask, signal, () => heldForPerson(lane, page.url())), signal)
    },
    async look(signal) {
      const page = await withAbort(ensurePage(), signal)
      armIdleClose()
      const masked = await maskSecrets(page).catch(() => null)
      const shot = await withAbort(page.screenshot({ type: 'jpeg', quality: 60, scale: 'css', fullPage: false }), signal).catch(() => null)
      await masked?.uncover().catch(() => undefined)
      if (shot) deps.onLook?.(page.url(), masked?.covered ?? 0)
      return shot ? { data: shot.toString('base64'), mimeType: 'image/jpeg' } : null
    },
    followRedirect(url, signal) {
      return deps.network.follow(url, signal)
    },
    async fetchPage(url, signal) {
      await aside(signal)
      const asked = performance.now()
      return readOnLane(lane, signal, async (tab, visible) => {
        const queued = performance.now()
        const got = await withAbort(tabOrPlain(tab, /^https?:\/\//i.test(url) ? () => fetchPlainPage(url, signal, deps.network.fetch) : undefined, signal), signal)
        if ('read' in got) { flog('browser', `read without a tab: ${new URL(url).host}`); return got.read }
        const page = got.tab
        armIdleClose()
        const started = performance.now()
        let download = false
        const response = await withAbort(page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }), signal).catch((error: unknown) => {
          if (!/^https?:\/\//i.test(url) || !/ERR_ABORTED|download/i.test(String(error))) throw error
          download = true
          return null
      })
      if (download || response && !/html|xml|text\/plain/i.test(response.headers()['content-type'] ?? 'html')) return fetchPlainPage(url, signal, deps.network.fetch)
      const status = response?.status() ?? 0
      const loaded = performance.now()
      const result = await withAbort(readWhenReady(page, reading => readPage(page, reading), signal), signal)
      const read = performance.now()
      if (started - queued >= NEW_PAGE_MS || read - asked > SLOW_OPEN_MS) flog('browser', `${read - asked > SLOW_OPEN_MS ? 'slow open' : 'open'} ${new URL(url).host}: waited ${Math.round(queued - asked)}ms, page ${Math.round(started - queued)}ms, loaded ${Math.round(loaded - started)}ms, read ${Math.round(read - loaded)}ms`)
      armIdleClose()
      const reading = visible ? markReading(result) : { ...result, controls: [] }
      return { ...reading, requestedUrl: url, ...(status >= 400 ? { status } : {}) }
      })
    },
  }
}
