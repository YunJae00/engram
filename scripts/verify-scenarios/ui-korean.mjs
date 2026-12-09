import { rowButton, speak } from './lib/rooms.mjs'

const WAIT_MS = 5_000
const MAX_LISTED = 50
const ALL_REGIONS = ['list', 'room', 'sheets', 'settings']
const ALLOW_PHRASES = ['Claude Code', 'Claude Desktop']
const ALLOW = new Set([
  'Openus', 'Claude', 'ChatGPT', 'Codex', 'OpenAI', 'Gemini', 'Sky', 'Orbit', 'GitHub', 'Obsidian',
  'Chrome', 'Edge', 'Brave', 'Windows', 'Mac', 'MCP', 'CLI', 'API', 'URL', 'JSON',
  'PNG', 'JPG', 'JPEG', 'PDF', 'Cmd', 'Ctrl', 'Shift', 'Alt', 'Esc', 'Enter',
])
const HANGUL = /[\uAC00-\uD7A3]/
const LIST_SEL = '[data-testid="list-window"]'
const ROOM_SEL = '[data-testid="main-room"]'
const SETTINGS_SEL = '[data-testid="settings-view"]'

const short = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 200)
const pause = (ms) => new Promise((done) => setTimeout(done, ms))

async function until(probe, ms = WAIT_MS) {
  const end = Date.now() + ms
  let reason
  do {
    reason = await probe().catch(short)
    if (!reason) return ''
    await pause(100)
  } while (Date.now() < end)
  return reason
}

function collect(page, root) {
  return page.evaluate((root) => {
    const base = globalThis.document.querySelector(root)
    if (!base) return { error: `no ${root}` }
    const visible = (el) => el.checkVisibility({ checkVisibilityCSS: true }) && !el.closest('[translate=no]')
    const whereOf = (el) => {
      const marked = el.closest('[data-testid]')
      return marked ? `[data-testid="${marked.getAttribute('data-testid')}"]` : el.tagName.toLowerCase()
    }
    const seen = new Set()
    const items = []
    const add = (raw, el) => {
      const text = raw.replace(/\s+/g, ' ').trim()
      if (!text) return
      const where = whereOf(el)
      const key = `${text}\n${where}`
      if (seen.has(key)) return
      seen.add(key)
      items.push({ text, where })
    }
    const walker = globalThis.document.createTreeWalker(base, globalThis.NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement
      if (!el || el.closest('script, style')) continue
      const option = el.closest('option')
      const shown = option ? option.closest('select') : el
      if (!shown || !visible(shown)) continue
      add(node.nodeValue ?? '', el)
    }
    for (const el of [base, ...base.querySelectorAll('*')]) {
      if (!visible(el)) continue
      for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
        const value = el.getAttribute(name)
        if (value) add(value, el)
      }
    }
    return { items }
  }, root)
}

function isOffending(text, phrases) {
  let rest = text.replace(/https?:\/\/\S+/g, ' ').replace(/(?:^|\s)(?:~?\/|[A-Za-z]:\\)\S+/g, ' ')
  for (const phrase of phrases) rest = rest.split(phrase).join(' ')
  rest = rest.replace(/[A-Za-z]+/g, (token) => (ALLOW.has(token) ? ' ' : token))
  return /[A-Za-z]{3,}/.test(rest)
}

export async function run(page, { expect }) {
  const regions = (process.env.UI_KOREAN_REGIONS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const unknown = regions.find((name) => !ALL_REGIONS.includes(name))
  if (unknown !== undefined) {
    return { ok: false, evidence: { regions, checks: { regions: `unknown region ${unknown}` }, failures: ['regions'] } }
  }
  const selected = regions.length ? regions : ALL_REGIONS
  const checks = {}
  const failures = []
  const offending = { list: [], room: [], sheets: [], settings: [], en: [] }
  const scanned = { list: 0, room: 0, sheets: 0, settings: 0 }
  const evidence = { regions: selected, checks, failures, scanned, offending }

  await speak(page, expect, 'ko')
  const bots = await page.evaluate(() => globalThis.engram.botsList())
  const lead = bots.find((bot) => bot.primary === true)
  const user = []
  for (const bot of bots) for (const value of [bot.name, bot.label, bot.purpose]) if (typeof value === 'string' && value !== '') user.push(value)
  const phrases = [...user, ...ALLOW_PHRASES].sort((a, b) => b.length - a.length)
  const record = (list, item) => {
    if (list.length < MAX_LISTED) list.push({ text: Array.from(item.text).slice(0, 120).join(''), where: item.where })
  }
  const scan = async (region, root) => {
    const result = await collect(page, root)
    if (result.error) return result.error
    if (!result.items.some((item) => HANGUL.test(item.text))) return `no Korean text in ${root}`
    scanned[region] += result.items.length
    const bad = result.items.filter((item) => isOffending(item.text, phrases))
    for (const item of bad) record(offending[region], item)
    return bad.length ? `${bad.length} English string(s) in ${root}, first '${bad[0].text}' at ${bad[0].where}` : ''
  }
  const check = async (id, region, body) => {
    if (region !== null && !selected.includes(region)) { checks[id] = 'skipped'; return true }
    const reason = await body().catch(short)
    if (reason) { checks[id] = reason; failures.push(id) } else checks[id] = 'pass'
    return !reason
  }
  const settingsLabel = (want) => until(async () => {
    const label = await page.getByTestId('list-settings').getAttribute('aria-label', { timeout: WAIT_MS })
    return label === want ? '' : `list-settings aria-label is ${JSON.stringify(label)}, expected '${want}'`
  })
  const visibleOf = (sel, what) => until(async () => await page.locator(sel).first().isVisible() ? '' : `${what} not visible`)
  const goneOf = (sel, what) => until(async () => await page.locator(sel).first().isVisible() ? `${what} still visible` : '')
  const sheet = async (open, id) => {
    const sel = `[data-testid="${id}"]`
    await open()
    const shown = await visibleOf(sel, id)
    if (shown) return shown
    const reason = await scan('sheets', sel)
    await page.keyboard.press('Escape')
    return [reason, await goneOf(sel, id)].filter(Boolean).join('; ')
  }

  await check('ko-applied', null, () => settingsLabel('설정'))

  await check('ko-list', 'list', async () => {
    const reasons = [await scan('list', LIST_SEL)]
    await page.getByTestId('list-tab-chats').click({ timeout: WAIT_MS })
    reasons.push(await scan('list', LIST_SEL))
    await page.getByTestId('list-tab-people').click({ timeout: WAIT_MS })
    return reasons.filter(Boolean).join('; ')
  })

  await check('ko-room', 'room', async () => {
    const shown = await visibleOf(`${ROOM_SEL} [data-testid="bots-input"]`, 'bots-input')
    if (shown) return shown
    const reasons = [await scan('room', ROOM_SEL)]
    await page.locator(`${ROOM_SEL} [data-testid="bots-input-add"]`).click({ timeout: WAIT_MS })
    reasons.push(await visibleOf('[data-testid="composer-menu"]', 'composer-menu') || await scan('room', ROOM_SEL))
    await page.keyboard.press('Escape')
    return reasons.filter(Boolean).join('; ')
  })

  await check('ko-sheets', 'sheets', async () => {
    const plus = page.getByTestId('list-plus')
    const reasons = [
      await sheet(() => plus.click({ timeout: WAIT_MS }), 'list-plus-menu'),
      await sheet(async () => { await plus.click({ timeout: WAIT_MS }); await page.getByTestId('list-add-friend').click({ timeout: WAIT_MS }) }, 'add-friend-sheet'),
      await sheet(() => page.getByTestId('list-profile').click({ timeout: WAIT_MS }), 'my-sheet'),
      await sheet(() => rowButton(page, lead.id).locator('.list-row-face').click({ timeout: WAIT_MS }), 'profile-sheet'),
    ]
    return reasons.filter(Boolean).join('; ')
  })

  await check('ko-settings', 'settings', async () => {
    await page.getByTestId('list-settings').click({ timeout: WAIT_MS })
    const shown = await visibleOf(SETTINGS_SEL, 'settings-view')
    if (shown) return shown
    const reason = await scan('settings', SETTINGS_SEL)
    await page.keyboard.press('Escape')
    return [reason, await goneOf(SETTINGS_SEL, 'settings-view')].filter(Boolean).join('; ')
  })

  await check('en-restored', null, async () => {
    await speak(page, expect, 'en')
    const label = await settingsLabel('Settings')
    const result = await collect(page, LIST_SEL)
    if (result.error) return [label, result.error].filter(Boolean).join('; ')
    const korean = result.items.filter((item) => HANGUL.test(item.text))
    for (const item of korean) record(offending.en, item)
    return [label, korean.length ? `${korean.length} Korean string(s) in the list, first '${korean[0].text}'` : ''].filter(Boolean).join('; ')
  })

  return { ok: failures.length === 0, evidence }
}
