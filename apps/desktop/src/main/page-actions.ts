import type { Locator, Page } from 'playwright-core'
import { pressCommits, pressKeeps, type PageMove, type PressTarget, type Reader } from 'core'
import { readFrames } from './page-reader.js'
import { scrollDirection } from './page-scroll.js'
import { handOn, inspectControl, unmark } from './page-target.js'
export { handOn, unmark } from './page-target.js'


function actionError(error: unknown): string {
  console.error('[page-actions]', error)
  return error instanceof Error ? error.message : String(error)
}

export const FIND_TIMEOUT_MS = 3_000
const SETTLE_LOAD_MS = 900
const SETTLE_MS = 300
const KEYS = new Set(['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Space'])

export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: SETTLE_LOAD_MS }).catch(() => undefined)
  await page.waitForTimeout(SETTLE_MS)
}

async function inspected(hand: Locator): Promise<ReturnType<typeof inspectControl> | null> {
  try {
    return await hand.evaluate(inspectControl, undefined, { timeout: FIND_TIMEOUT_MS })
  } catch {
    return null
  }
}

export type Ask = ((what: { words: string; url: string; scope?: string }) => Promise<'approve' | 'always' | 'cancel' | 'later'>) & { reading?: () => boolean }
export type Held = () => boolean
const left = (words: string): PageMove => ({ ok: false, refused: words.slice(0, 80), left: true })
const commitsFor = (control: PressTarget, ask?: Ask) => pressCommits(control) || (ask?.reading?.() === true && pressKeeps(control.words))

async function allowed(page: Page, words: string, ask?: Ask): Promise<'yes' | 'no' | 'theirs' | 'later'> {
  if (!ask) return 'no'
  const said = await ask({ words: words.slice(0, 80), url: page.url() }).catch(() => 'cancel' as const)
  if (said === 'approve' || said === 'always') return 'yes'
  if (said === 'later') return 'later'
  return 'theirs'
}

function missing(target: string): PageMove {
  if (/^#\d+/.test(target.trim())) return { ok: false, error: `"${target}" no longer matches the page you read - it has changed since, or has no such number. Call read_open_page for the current numbers, then name the control again` }
  return { ok: false, error: `could not find "${target}" on the page` }
}

export async function signature(page: Page): Promise<string> {
  const read = page
    .evaluate(() => {
      const states = Array.from(document.querySelectorAll('input, select, textarea, [aria-checked], [aria-selected], [aria-expanded], details')).map(el => {
        const input = el as HTMLInputElement
        return [el.tagName, input.type === 'password' ? '[protected]' : input.value, input.checked, input.disabled,
          el.getAttribute('aria-checked'), el.getAttribute('aria-selected'), el.getAttribute('aria-expanded'), el.hasAttribute('open')]
      })
      const text = (document.body?.innerText ?? '').slice(0, 200_000) + JSON.stringify(states)
      let hash = 0
      for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0
      return `${location.href}|${document.title}|${text.length}|${hash}`
    })
    .catch(() => '')
  return Promise.race([read, new Promise<string>((resolve) => setTimeout(() => resolve(''), SIGNATURE_MS).unref())])
}
const SIGNATURE_MS = 5_000

const CHOICES_LISTED = 8
const controlName = (line: string) => line.split(' | row: ')[0]!.replace(/^#\d+ \[[^\]]*\] /, '').replace(/ \([^)]*\)$/, '').toLowerCase()
async function choicesFor(page: Page, target: string): Promise<string[]> {
  const reading = await readFrames(page).catch(() => null)
  const wanted = target.toLowerCase()
  return (reading?.lines ?? []).filter((line) => controlName(line) === wanted || controlName(line).includes(wanted))
}
async function soleControl(page: Page, target: string): Promise<string | null> {
  const exact = (await choicesFor(page, target)).filter(line => controlName(line) === target.toLowerCase())
  return exact.length === 1 ? /^#\d+/.exec(exact[0]!)?.[0] ?? null : null
}
async function ambiguity(page: Page, target: string): Promise<PageMove> {
  const choices = await choicesFor(page, target)
  const shown = choices.slice(0, CHOICES_LISTED).join(', ')
  return {
    ok: false,
    error: choices.length
      ? `"${target}" is on this page in more than one place - press one by its number: ${shown}`
      : `"${target}" is on this page in more than one place, and none of them is a control the page named; look at the page and press the point you mean`,
  }
}

type PointerSink = (page: Page, x: number, y: number, kind: 'move' | 'press') => void
let pointerSink: PointerSink | null = null

export function setPointerSink(sink: PointerSink | null): void {
  pointerSink = sink
}

async function showHand(page: Page, hand: Locator, kind: 'move' | 'press'): Promise<void> {
  if (!pointerSink) return
  try {
    const box = await hand.boundingBox({ timeout: 1_000 })
    const size = page.viewportSize()
    if (!box || !size) return
    pointerSink(page, (box.x + box.width / 2) / size.width, (box.y + box.height / 2) / size.height, kind)
  } catch {}
}

export async function pressOn(page: Page, target: string, signal?: AbortSignal, ask?: Ask, held?: Held): Promise<PageMove> {
  let aim = await handOn(page, target, signal)
  if ('many' in aim) {
    const sole = await soleControl(page, target)
    if (!sole) return ambiguity(page, target)
    aim = await handOn(page, sole, signal)
  }
  if ('many' in aim) return ambiguity(page, target)
  if ('none' in aim) return missing(target)
  const hand = aim.hand
  let committed = false
  try {
    const control = await inspected(hand)
    if (!control) return missing(target)
    const commits = commitsFor(control, ask)
    if (commits && held?.()) return left(control.words)
    if (commits) {
      const said = await allowed(page, control.words, ask)
      if (said !== 'yes') return { ok: false, refused: control.words.slice(0, 80), ...(said === 'theirs' ? { theirs: true } : said === 'later' ? { later: true } : {}) }
    }
    const before = await signature(page)
    await hand.scrollIntoViewIfNeeded({ timeout: FIND_TIMEOUT_MS })
    await showHand(page, hand, 'press')
    signal?.throwIfAborted()
    committed = commits
    await hand.click({ timeout: FIND_TIMEOUT_MS })
    await settle(page)
    return { ok: true, changed: (await signature(page)) !== before, ...(commits ? { committed: true } : {}) }
  } catch (err) {
    return { ok: false, error: actionError(err), ...(committed ? { committed: true } : {}) }
  } finally {
    await unmark(page)
  }
}

export async function typeText(page: Page, target: string, text: string, asked: boolean, signal?: AbortSignal, reader: Reader = 'app'): Promise<PageMove> {
  const enter = asked && reader === 'app'
  const aim = await handOn(page, target, signal)
  if ('many' in aim) return ambiguity(page, target)
  if ('none' in aim) return missing(target)
  const hand = aim.hand
  try {
    const control = await inspected(hand)
    if (!control) return missing(target)
    if (control.secret) return { ok: false, refused: 'a password field' }
    if (!control.field) return { ok: false, error: `"${target}" is not a field to type into` }
    if (enter && (control.posts || (control.editable && control.multiline))) return { ok: false, refused: `${control.words || target} - Enter here could send or post content; type without Enter, then use press_key for approval` }
    if (enter && commitsFor(control)) return { ok: false, refused: `${control.words || target} - Enter here could submit or commit something` }
    const before = enter ? await signature(page) : ''
    await showHand(page, hand, 'move')
    await hand.fill(text, { timeout: FIND_TIMEOUT_MS })
    if (enter) await hand.press('Enter', { timeout: FIND_TIMEOUT_MS })
    await settle(page)
    if (asked && !enter) return { ok: true, refused: `Enter in ${control.words || target}`, left: true }
    return enter ? { ok: true, changed: (await signature(page)) !== before } : { ok: true }
  } catch (err) {
    return { ok: false, error: actionError(err) }
  } finally {
    await unmark(page)
  }
}

export async function chooseOption(page: Page, target: string, option: string, signal?: AbortSignal, ask?: Ask, held?: Held): Promise<PageMove> {
  const aim = await handOn(page, target, signal)
  if ('many' in aim) return ambiguity(page, target)
  if ('none' in aim) return missing(target)
  const hand = aim.hand
  try {
    const control = await inspected(hand)
    if (!control) return missing(target)
    if (control.select) {
      try {
        await showHand(page, hand, 'press')
        await hand.selectOption({ label: option }, { timeout: FIND_TIMEOUT_MS })
      } catch {
        await hand.selectOption(option, { timeout: FIND_TIMEOUT_MS })
      }
      await settle(page)
      return { ok: true }
    }
    if (commitsFor(control, ask)) return held?.() ? left(control.words) : { ok: false, refused: control.words.slice(0, 80) }
    await hand.click({ timeout: FIND_TIMEOUT_MS })
    await page.waitForTimeout(SETTLE_MS)
  } catch (err) {
    return { ok: false, error: actionError(err) }
  } finally {
    await unmark(page)
  }
  return pressOn(page, option, signal, ask?.reading?.() ? ask : undefined, held)
}

async function viewport(page: Page): Promise<{ width: number; height: number } | null> {
  try {
    const size = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    return size && Number.isFinite(size.width) && size.width > 0 && Number.isFinite(size.height) && size.height > 0 ? size : null
  } catch { return null }
}

const NO_VIEWPORT: PageMove = { ok: false, error: 'The page viewport is unavailable; no pointer action was made. Call read_open_page or look to re-observe it before trying again; if it stays unavailable, use another source or report the blocker.' }

export async function scrollPage(page: Page, to: string, signal?: AbortSignal): Promise<PageMove> {
  try {
    signal?.throwIfAborted()
    const where = to.trim().toLowerCase()
    const direction = ['down', 'up', 'left', 'right', 'bottom', 'top'].includes(where)
    const moved = direction ? await scrollDirection(page, where) : null
    if (moved !== null) {
      await settle(page)
      return { ok: true, changed: moved }
    } else if (direction) {
      const size = await viewport(page)
      if (!size) return NO_VIEWPORT
      signal?.throwIfAborted()
      const step = Math.round(size.height * 0.8)
      if (where === 'bottom' || where === 'top')
        await page.evaluate((end) => window.scrollTo({ top: end ? document.documentElement.scrollHeight : 0 }), where === 'bottom')
      await page.mouse.move(Math.round(size.width / 2), Math.round(size.height / 2))
      if (where === 'left' || where === 'right') await page.mouse.wheel(where === 'right' ? size.width * 0.8 : -size.width * 0.8, 0)
      else await page.mouse.wheel(0, where === 'down' || where === 'bottom' ? step : -step)
    } else {
      const aim = await handOn(page, to, signal)
      if ('many' in aim) return ambiguity(page, to)
      if ('none' in aim) return missing(to)
      await aim.hand.scrollIntoViewIfNeeded({ timeout: FIND_TIMEOUT_MS })
    }
    await settle(page)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: actionError(err) }
  } finally { await unmark(page) }
}

export async function pressPoint(page: Page, x: number, y: number, ask?: Ask, signal?: AbortSignal, held?: Held): Promise<PageMove> {
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return { ok: false, error: 'a point is given in fractions of the picture, between 0 and 1' }
  let committed = false
  try {
    signal?.throwIfAborted()
    const size = await viewport(page)
    if (!size) return NO_VIEWPORT
    const at = { x: Math.round(x * size.width), y: Math.round(y * size.height) }
    const target = await page.evaluateHandle((point) => {
      let el = document.elementFromPoint(point.x, point.y)
      while (el?.shadowRoot) {
        const child = el.shadowRoot.elementFromPoint(point.x, point.y)
        if (!child || child === el) break
        el = child
      }
      return el?.matches('iframe,frame') ? null : el
    }, at)
    let there: ReturnType<typeof inspectControl> | null
    try {
      const hand = target.asElement()
      there = hand ? await hand.evaluate(inspectControl) : null
    } finally { await target.dispose() }
    if (!there) return { ok: false, error: 'nothing is at that point of the picture' }
    const commits = commitsFor(there, ask)
    if (commits && held?.()) return left(there.words || 'what is at that point')
    if (commits) {
      const said = await allowed(page, there.words, ask)
      if (said !== 'yes') return { ok: false, refused: there.words || 'what is at that point', ...(said === 'theirs' ? { theirs: true } : said === 'later' ? { later: true } : {}) }
    }
    const before = await signature(page)
    signal?.throwIfAborted()
    pointerSink?.(page, x, y, 'press')
    committed = commits
    await page.mouse.click(at.x, at.y)
    await settle(page)
    return { ok: true, changed: (await signature(page)) !== before, ...(commits ? { committed: true } : {}) }
  } catch (err) {
    return { ok: false, error: actionError(err), ...(committed ? { committed: true } : {}) }
  }
}

export async function hoverOn(page: Page, target: string, signal?: AbortSignal): Promise<PageMove> {
  const aim = await handOn(page, target, signal)
  if ('many' in aim) return ambiguity(page, target)
  if ('none' in aim) return missing(target)
  try {
    await showHand(page, aim.hand, 'move')
    await aim.hand.hover({ timeout: FIND_TIMEOUT_MS })
    await page.waitForTimeout(SETTLE_MS * 2)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: actionError(err) }
  } finally {
    await unmark(page)
  }
}

export async function pressKey(page: Page, named: string, signal?: AbortSignal, ask?: Ask, held?: Held): Promise<PageMove> {
  if (signal?.aborted) throw new Error('canceled')
  const key = [...KEYS].find(one => one.toLowerCase() === named.trim().toLowerCase()) ?? named
  if (!KEYS.has(key)) return { ok: false, error: `"${key}" is not a key that can be pressed here; one of ${[...KEYS].join(', ')}` }
  let committed = false
  try {
    const before = await signature(page)
    if (key === 'Enter' || key === 'Space') {
      let frame = page.mainFrame()
      for (;;) {
        const active = await frame.evaluateHandle(() => {
          let node = document.activeElement
          while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement
          return node
        })
        try {
          const hand = active.asElement()
          if (!hand) return { ok: false, error: 'The focused control could not be inspected' }
          const child = await hand.contentFrame()
          if (child) { frame = child; continue }
          const control = await hand.evaluate(inspectControl)
          const sends = key === 'Enter' && (control.posts || (control.editable && control.multiline))
          if (!control.secret && (sends || control.posts || ((!control.field || key === 'Enter') && commitsFor(control, ask))) && held?.()) return left(`${key} in ${control.words || 'the focused field'}`)
          if (control.secret || !sends && (control.posts || ((!control.field || key === 'Enter') && commitsFor(control, ask))))
            return { ok: false, refused: `${key} here could submit or commit something` }
          if (sends) {
            const url = page.url(), words = `Send using Enter in ${control.words || 'the editable field'}`
            const verdict = await allowed(page, words, ask)
            if (verdict !== 'yes') return { ok: false, refused: words, ...(verdict === 'later' ? { later: true } : verdict === 'theirs' ? { theirs: true } : {}) }
            const focused = await hand.evaluate(node => {
              let active = document.activeElement
              while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
              return node.isConnected && (node === active || !!active && node.contains(active))
            })
            if (!focused || page.url() !== url || JSON.stringify(await hand.evaluate(inspectControl)) !== JSON.stringify(control)) return { ok: false, error: 'The approved input changed. Read the page and ask again.' }
          }
          if (signal?.aborted) throw new Error('canceled')
          committed = sends
          await hand.press(key, { timeout: FIND_TIMEOUT_MS })
          break
        } finally {
          await active.dispose()
        }
      }
    } else {
      if (signal?.aborted) throw new Error('canceled')
      await page.keyboard.press(key)
    }
    await settle(page)
    return { ok: true, changed: (await signature(page)) !== before, ...(committed ? { committed: true } : {}) }
  } catch (err) {
    if (signal?.aborted) throw new Error('canceled')
    return { ok: false, error: actionError(err), ...(committed ? { committed: true } : {}) }
  }
}
