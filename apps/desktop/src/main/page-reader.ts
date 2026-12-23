import type { Frame, Page } from 'playwright-core'
import { readClickListeners } from './page-listeners.js'
import { takesRoom } from './page-frame-room.js'
import type { FrameReading, PageReading } from './page-reading.js'
export type { FrameReading } from './page-reading.js'


type ControlPlace = { frame: Frame; local: number; control: string }
const placed = new WeakMap<Page, Map<number, ControlPlace>>()
const observations = new WeakMap<Page, { page: string; document: number; revision: number }>()
let pageSerial = 0

export function observationOf(page: Page): { page: string; document: number; revision: number } {
  let value = observations.get(page)
  if (!value) {
    value = { page: `page-${++pageSerial}`, document: 0, revision: 0 }
    observations.set(page, value)
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) { value!.document++; placed.delete(page) }
      else for (const [id, place] of placed.get(page) ?? []) if (place.frame === frame) placed.get(page)?.delete(id)
    })
  }
  return value
}

export const HAND_MARK = 'data-engram-hand'
const FRAME_READ_MS = 12_000
const SUBFRAME_READ_MS = 4_000

export function readDocument(mark?: number): FrameReading {
  const roots: (Document | ShadowRoot)[] = [document]
  for (const root of roots) for (const el of Array.from(root.querySelectorAll('*'))) {
    el.removeAttribute('data-engram-hand')
    if (el.shadowRoot) roots.push(el.shadowRoot)
  }
  const scope = globalThis as typeof globalThis & { __engramClickListeners?: WeakSet<Element>; __engramControlRefs?: { epoch: string; next: number; ids: WeakMap<Element, number> } }
  const refs = scope.__engramControlRefs ??= { epoch: `${performance.timeOrigin}-${Math.random()}`, next: 0, ids: new WeakMap() }
  const INTERACTIVE =
    'button, input, select, textarea, a[href], summary, [role="button"], [role="tab"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="checkbox"], [role="radio"], [role="combobox"], [role="switch"], [role="treeitem"], [role="textbox"], [role="searchbox"], [onclick], [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'])
  const HIDDEN_CAP = 20_000
  const clean = (value: string | null | undefined): string => (value ?? '').replace(/\s+/g, ' ').trim()
  const shown = (el: Element): boolean => {
    const node = el as HTMLElement
    if (node.hidden || node.getAttribute('aria-hidden') === 'true') return false
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  const ELEMENT_CAP = 30_000
  const all: Element[] = []
  const walk = (root: Document | ShadowRoot | Element): void => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (all.length >= ELEMENT_CAP) return
      all.push(el)
      if (el.shadowRoot) walk(el.shadowRoot)
    }
  }
  walk(document)
  const parentOf = (el: Element): Element | null => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null)
  const foldedOf = new Map<Element, boolean>()
  const ownFolded = new Map<Element, boolean>()
  const pointerOf = new Map<Element, boolean>()
  for (const el of all) {
    const style = getComputedStyle(el)
    const own =
      (el as HTMLElement).hidden || style.display === 'none' || (el.closest('details:not([open])') !== null && el.closest('summary') === null)
    ownFolded.set(el, own)
    pointerOf.set(el, style.cursor === 'pointer')
    const parent = parentOf(el)
    foldedOf.set(el, own || (parent ? (foldedOf.get(parent) ?? false) : false))
  }
  const pressable = (el: Element, rect: DOMRect): boolean => {
    const react = Object.keys(el).find(key => key.startsWith('__reactProps$'))
    const props = react ? Object.getOwnPropertyDescriptor(el, react)?.value : undefined
    const registered = scope.__engramClickListeners?.has(el) || typeof (el as HTMLElement).onclick === 'function' || typeof props?.onClick === 'function'
    if (registered && !['HTML', 'BODY'].includes(el.tagName) && rect.width * rect.height < innerWidth * innerHeight * 0.5) return true
    if (!pointerOf.get(el)) return false
    for (let up = parentOf(el); up; up = parentOf(up)) {
      const box = up.getBoundingClientRect()
      if (pointerOf.get(up) && !['HTML', 'BODY'].includes(up.tagName) && box.width * box.height <= innerWidth * innerHeight * 0.5) return false
    }
    if (rect.width * rect.height > innerWidth * innerHeight * 0.5) return false
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return true
    const at = document.elementFromPoint(x, y)
    return at === null || at === el || el.contains(at) || at.contains(el)
  }
  const main = document.body
  let text = (main?.innerText ?? '').replace(/\n{3,}/g, '\n\n')
  for (const el of all)
    if (el.shadowRoot)
      for (const child of Array.from(el.shadowRoot.children)) {
        const words = (child as HTMLElement).innerText ?? ''
        if (words.trim()) text += `\n${words}`
      }
  const hidden: string[] = []
  let hiddenLength = 0
  for (const el of all) {
    if (SKIP.has(el.tagName) || !ownFolded.get(el)) continue
    const parent = parentOf(el)
    if (parent && foldedOf.get(parent)) continue
    const words = clean(el.textContent)
    if (words.length < 20) continue
    hidden.push(words.slice(0, 2_000))
    hiddenLength += Math.min(words.length, 2_000)
    if (hiddenLength > HIDDEN_CAP) break
  }
  const LINKS_MAX = 200
  const CHROME = 'nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], [aria-hidden="true"]'
  const seen = new Set<string>()
  const own: { text: string; url: string }[] = [], chrome: { text: string; url: string }[] = []
  for (const el of all) {
    if (el.tagName !== 'A' || foldedOf.get(el)) continue
    const href = (el as HTMLAnchorElement).href
    const label = clean((el as HTMLElement).innerText)
    if (!/^https?:/.test(href) || label.length < 4 || seen.has(`${href}\n${label}`)) continue
    try {
      if (new URL(href).href.split('#')[0] === location.href.split('#')[0]) continue
    } catch {
      continue
    }
    seen.add(`${href}\n${label}`)
    if (el.closest(CHROME)) chrome.push({ text: label.slice(0, 120), url: href })
    else own.push({ text: label.slice(0, 120), url: href })
    if (own.length >= LINKS_MAX) break
  }
  const links = [...own, ...chrome].slice(0, LINKS_MAX)
  const textOfIds = (ids: string | null): string =>
    (ids ?? '')
      .split(/\s+/)
      .map((id) => clean(document.getElementById(id)?.textContent))
      .filter(Boolean)
      .join(' ')
  const names = new Map<Element, string>()
  const nameOf = (el: Element): string => {
    const known = names.get(el)
    if (known !== undefined) return known
    const name = nameFor(el)
    names.set(el, name)
    return name
  }
  const nameFor = (el: Element): string => {
    const node = el as HTMLElement
    const own = clean(node.innerText)
    const candidates = [
      node.getAttribute('aria-label'),
      textOfIds(node.getAttribute('aria-labelledby')),
      node.getAttribute('title'),
      Array.from(node.querySelectorAll('img[alt]'))
        .map((img) => img.getAttribute('alt'))
        .join(' '),
      clean(node.querySelector('svg > title')?.textContent),
      /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName) ? '' : own.length <= 80 ? own : own.slice(0, 77) + '…',
      node.getAttribute('placeholder'),
      node.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(node.getAttribute('type') ?? '') ? node.getAttribute('value') : null,
      node.id ? clean(document.querySelector(`label[for="${CSS.escape(node.id)}"]`)?.textContent) : null,
      clean(node.closest('label')?.textContent),
      node.getAttribute('name'),
      node.getAttribute('data-tooltip') ?? node.getAttribute('data-title') ?? node.getAttribute('data-original-title'),
    ]
    for (const one of candidates) {
      const value = clean(one)
      if (value) return value.slice(0, 80)
    }
    const hint = (node.className && typeof node.className === 'string' ? node.className : '').match(
      /\b(prev|previous|next|close|search|menu|expand|collapse|arrow|calendar|filter|back|forward|up|down|left|right|first|last|more|plus|minus|add|remove|toggle|settings|home)\b/i,
    )
    return hint ? `(icon: ${hint[1]!.toLowerCase()})` : ''
  }
  const inFront = (el: Element): boolean => {
    for (let up: Element | null = el; up; up = up.parentElement) if (getComputedStyle(up).opacity === '0') return false
    const r = el.getBoundingClientRect(), left = Math.max(r.left, 0), top = Math.max(r.top, 0), width = Math.min(r.right, innerWidth) - left, height = Math.min(r.bottom, innerHeight) - top
    return width >= 4 && height >= 4 && [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].some(([x, y]) => {
      let hit: Node | null = document.elementFromPoint(left + width * x!, top + height * y!)
      while (hit && hit !== el) hit = hit.parentNode ?? (hit as ShadowRoot).host ?? null
      return hit === el
    })
  }
  const behindSheet = (el: Element): boolean => {
    const r = el.getBoundingClientRect()
    const beside = [[0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98], [0.5, 0.02], [0.5, 0.98]]
      .map(([x, y]) => [innerWidth * x!, innerHeight * y!] as const)
      .filter(([x, y]) => x < r.left || x > r.right || y < r.top || y > r.bottom)
    return beside.length > 0 && beside.every(([x, y]) => {
      const hit = document.elementFromPoint(x, y)
      if (!hit || el.contains(hit) || hit === document.body || hit === document.documentElement) return false
      const position = getComputedStyle(hit).position, box = hit.getBoundingClientRect()
      return (position === 'fixed' || position === 'absolute') && box.width >= innerWidth * 0.9 && box.height >= innerHeight * 0.9
    })
  }
  const dialogOf = (): Element | null => {
    const declared = Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')).filter((el) => shown(el) && inFront(el))
    if (declared.length > 0) return declared[declared.length - 1]!
    let best: Element | null = null, bestArea = 0
    for (const el of all) {
      if (!shown(el)) continue
      const style = getComputedStyle(el as HTMLElement)
      if (style.position !== 'fixed' && style.position !== 'absolute') continue
      if (Number(style.zIndex) < 10) continue
      const rect = el.getBoundingClientRect()
      const area = rect.width * rect.height
      if (area < 40_000 || area > innerWidth * innerHeight * 0.9) continue
      if (el.querySelector('button, [role="button"], input, a[href]') === null) continue
      if (!inFront(el)) continue
      if (!behindSheet(el)) continue
      if (area > bestArea) {
        best = el
        bestArea = area
      }
    }
    return best
  }
  const openDialog = dialogOf()
  const dialog = openDialog ? clean((openDialog as HTMLElement).innerText).slice(0, 1_200) : ''

  const faults: string[] = []
  const faultSeen = new Set<string>()
  for (const el of all) {
    if (faults.length >= 12) break
    if (!shown(el)) continue
    const node = el as HTMLInputElement
    const invalid =
      el.getAttribute('aria-invalid') === 'true' ||
      (typeof node.checkValidity === 'function' && node.willValidate && !node.checkValidity())
    if (!invalid) continue
    const said =
      clean(textOfIds(el.getAttribute('aria-errormessage'))) ||
      clean(textOfIds(el.getAttribute('aria-describedby'))) ||
      clean(node.validationMessage) ||
      'the page marked this as not filled in correctly'
    const line = `${nameOf(el) || el.tagName.toLowerCase()}: ${said}`.slice(0, 160)
    if (faultSeen.has(line)) continue
    faultSeen.add(line)
    faults.push(line)
  }

  const controls: FrameReading['controls'] = []
  const values: string[] = []
  let valueLength = 0
  let marked: Element | null = null
  for (const el of all) {
    if (foldedOf.get(el) || !shown(el)) continue
    const declared = el.matches(INTERACTIVE)
    if (!declared && !pressable(el, el.getBoundingClientRect())) continue
    const tag = el.tagName.toLowerCase()
    const type = (el.getAttribute('type') ?? '').toLowerCase()
    if (tag === 'input' && type === 'hidden') continue
    const outer = el.parentElement?.closest(INTERACTIVE)
    if (outer && shown(outer) && nameOf(outer) === nameOf(el)) continue
    let row = el.closest('tr, [role="row"], li, [role="listitem"]')
    if (!row) for (let parent = parentOf(el); parent && parent !== document.body; parent = parentOf(parent)) {
      if (scope.__engramClickListeners?.has(parent) && clean((parent as HTMLElement).innerText).length <= 300) { row = parent; break }
    }
    const groups: string[] = []
    for (let parent = parentOf(el); parent && parent !== document.body; parent = parentOf(parent)) {
      if (!parent.matches('section, article, fieldset, [role="group"], [role="region"], [role="dialog"], [role="list"], [role="gridcell"]')) continue
      const label = clean(parent.getAttribute('aria-label')) || textOfIds(parent.getAttribute('aria-labelledby')) || clean(parent.querySelector(':scope > legend, :scope > h1, :scope > h2, :scope > h3, :scope > h4')?.textContent)
      if (label && !groups.includes(label)) groups.unshift(label.slice(0, 100))
      if (groups.length >= 3) break
    }
    const rowName = [...groups, ...(row ? [clean((row as HTMLElement).innerText).slice(0, 180)] : [])].join(' > ')
    const controlName = nameOf(el)
    const kind = !declared
      ? 'clickable'
      : (el.getAttribute('role') ?? (tag === 'input' ? `input:${type || 'text'}` : tag === 'a' ? 'link' : tag))
    const expanded = el.getAttribute('aria-expanded')
    const input = el as HTMLInputElement
    const state = [
      expanded === 'true' ? 'open' : expanded === 'false' ? 'closed' : '',
      el.getAttribute('aria-selected') === 'true' || (tag === 'input' && (type === 'checkbox' || type === 'radio') && input.checked) ? 'selected' : '',
      (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true' ? 'disabled' : '',
    ]
      .filter(Boolean)
      .join(', ')
    if (!refs.ids.has(el)) refs.ids.set(el, ++refs.next)
    const index = controls.push({ kind, name: controlName, state, ref: `${refs.epoch}:${refs.ids.get(el)}`, ...(rowName && rowName !== controlName ? { context: rowName } : {}) })
    if (valueLength < 64_000 && (tag === 'textarea' || tag === 'select' || (tag === 'input' && !/^(button|submit|reset|image|file|checkbox|radio)$/.test(type)) || el.getAttribute('contenteditable') === 'true')) {
      const secret = type === 'password' || /(?:password|one-time-code|cc-)/i.test(el.getAttribute('autocomplete') ?? '')
        || /password|passwd|secret|token|api.?key|otp/i.test(`${el.id} ${el.getAttribute('name') ?? ''}`)
      const value = secret ? '[protected]' : tag === 'select'
        ? Array.from((el as HTMLSelectElement).selectedOptions).map((option) => option.text).join(', ')
        : 'value' in el ? String((el as HTMLInputElement).value) : (el as HTMLElement).innerText
      values.push(`${nameOf(el) || kind}: ${value ? JSON.stringify(value.slice(0, 6000)) : '[current field empty; saved record value not established]'}${value.length > 6000 ? ' [value truncated]' : ''}`)
      valueLength += values[values.length - 1]!.length
    }
    if (index === mark) marked = el
  }
  if (valueLength >= 64_000) values.push('[Additional form values omitted from this extract.]')
  if (all.length >= ELEMENT_CAP) text += '\n[Page element limit reached; scroll or narrow the page before concluding a target is absent.]'
  if (marked) marked.setAttribute('data-engram-hand', '')
  return {
    text: values.length ? `Current form values (read directly, including fields outside the viewport):\n${values.join('\n')}\n\n${text}` : text,
    hidden: hidden.join('\n'),
    hasPasswordField: Array.from(document.querySelectorAll('input[type="password"]')).some(el => {
      for (let node: Element | null = el; node; node = node.parentElement) {
        if ((node as HTMLElement).hidden || node.getAttribute('aria-hidden') === 'true') return false
        const style = getComputedStyle(node)
        if (style.display === 'none' || style.visibility === 'hidden') return false
      }
      return true
    }),
    links,
    controls,
    dialog,
    faults,
  }
}

const CONTEXT_REPLACED = /execution context was destroyed/i

async function readFrame(frame: Frame, patience: number, again = true): Promise<FrameReading | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const reading = await Promise.race([
      frame.evaluate(readDocument, undefined),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('frame read timed out')), patience) }),
    ])
    if (!reading || typeof reading.text !== 'string' || typeof reading.hidden !== 'string' || typeof reading.dialog !== 'string' || typeof reading.hasPasswordField !== 'boolean'
      || !Array.isArray(reading.controls) || !Array.isArray(reading.links) || !Array.isArray(reading.faults))
      return null
    return reading
  } catch (error) {
    return again && CONTEXT_REPLACED.test(String(error)) ? readFrame(frame, patience, false) : null
  } finally {
    clearTimeout(timer)
  }
}

function frameName(frame: Frame): string {
  return frame.name() || frame.url().slice(0, 80)
}

export async function readFrames(page: Page, signal?: AbortSignal): Promise<PageReading> {
  return readCurrent(page, signal, 0)
}

async function readCurrent(page: Page, signal: AbortSignal | undefined, pass: number): Promise<PageReading> {
  signal?.throwIfAborted()
  await page.waitForLoadState?.('domcontentloaded')?.catch(() => undefined)
  const observation = observationOf(page)
  const document = observation.document
  const frames = [page.mainFrame(), ...page.frames().filter((frame) => frame !== page.mainFrame())]
  const map = new Map<number, ControlPlace>()
  const whole: PageReading = { text: '', hidden: '', hasPasswordField: false, links: [], controls: [], lines: [], dialog: '', faults: [] }
  await readClickListeners(page)
  const readings = await Promise.all(frames.map(async (frame, at) => at === 0 ? readFrame(frame, FRAME_READ_MS) : await takesRoom(frame) ? readFrame(frame, SUBFRAME_READ_MS) : 'unseen' as const))
  signal?.throwIfAborted()
  for (const [at, frame] of frames.entries()) {
    const reading = readings[at]
    if (reading === 'unseen') continue
    if (!reading) {
      if (at === 0) whole.faults.push('A frame could not be read. This extract is incomplete; reobserve before claiming all requested fields were checked.')
      else whole.text += `

[frame: ${frameName(frame)} - could not be read; anything in it is missing from this reading]`
      continue
    }
    if (!reading.text.trim() && reading.controls.length === 0) continue
    whole.text += (whole.text && reading.text.trim() ? `\n\n[frame: ${frameName(frame)}]\n` : '') + reading.text
    whole.hidden += (whole.hidden && reading.hidden ? '\n' : '') + reading.hidden
    whole.hasPasswordField ||= reading.hasPasswordField
    if (!whole.dialog && reading.dialog) whole.dialog = reading.dialog
    whole.faults.push(...reading.faults)
    whole.links.push(...reading.links)
    reading.controls.forEach((control, at) => {
      const index = whole.controls.length + 1
      whole.controls.push(control)
      map.set(index, { frame, local: at + 1, control: JSON.stringify(control) })
      whole.lines.push(`#${index} [${control.kind}] ${control.name || '(no words)'}${control.state ? ` (${control.state})` : ''}${control.context ? ` | row: ${control.context}` : ''}`)
    })
  }
  whole.links = whole.links.slice(0, 200)
  whole.faults = whole.faults.slice(0, 12)
  observation.revision++
  if (observation.document !== document) {
    placed.delete(page)
    if (pass < 1 && !signal?.aborted) return readCurrent(page, signal, pass + 1)
    whole.faults.push('The page navigated during this reading; read it again before acting.')
    return whole
  }
  placed.set(page, map)
  return whole
}

export function placeOf(page: Page, index: number): ControlPlace | null {
  return placed.get(page)?.get(index) ?? null
}
