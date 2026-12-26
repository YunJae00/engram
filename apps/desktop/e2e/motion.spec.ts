import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { generateKeyPairSync } from 'node:crypto'
import { changeFriends, createNote, initVault, keepFriend, vaultPaths } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, seededRoom, sendEngramEvent, settleAnimations } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const MOCK_DIR = fileURLToPath(new URL('../../../fixtures/mock-responses', import.meta.url))
let app: ElectronApplication | undefined
const dirs: string[] = []

type Seen = { id: string; motion: string; names: string[]; durations: number[]; running: boolean; changes: string[]; inner: string[]; path: number[] }
type ListLog = { frames: number[]; rows: Seen[] }
type Sent = { edges: number[]; first?: { opacity: string; own: number; height: number; bottom: number; input: number; atFoot: number; moves: { duration: number; changes: string[]; from: string }[] } }
type RoomLog = { cls: string; turn: string; names: string[]; durations: number[] }[]

async function launch(engine: 'none' | 'mock', seed: (vault: string) => Promise<unknown>): Promise<Page> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-motion-')), profile = await mkdtemp(join(TMP, 'e2e-motion-profile-'))
  dirs.push(vault, profile)
  await seed(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
  app = await electron.launch({ args: [MAIN_ENTRY, '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: engine, ENGRAM_MOCK_DIR: MOCK_DIR,
    ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const list = await listWindow(app)
  await expect(list.getByTestId('list-plus')).toBeEnabled()
  return list
}

const token = (page: Page, name: string) => page.evaluate(one => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(one)), name)

const watchList = (page: Page) => page.evaluate(() => {
  const log: ListLog = { frames: [], rows: [] }
  ;(window as unknown as { motionLog: ListLog }).motionLog = log
  const below = () => { const next = document.querySelector('[data-testid=list-section-mine]')!.nextElementSibling!; return (next.querySelector('.list-section-head') ?? next).getBoundingClientRect().top }
  const frame = () => { log.frames.push(below()); requestAnimationFrame(frame) }
  requestAnimationFrame(frame)
  new MutationObserver(() => {
    for (const row of document.querySelectorAll<HTMLElement>('.list-row[data-motion]')) {
      const id = row.dataset.testid!, motion = row.dataset.motion!
      if (log.rows.some(one => one.id === id && one.motion === motion)) continue
      const own = row.getAnimations(), all = document.querySelector('.list-panel')!.getAnimations({ subtree: true }).filter(one => !(one.effect as KeyframeEffect).target!.closest('.avatar') && !['settle', 'settle-current'].includes((one as CSSAnimation).animationName) && (one as CSSTransition).transitionProperty !== 'background-color'), running = all.some(one => one.playState === 'running'), at = all.map(one => one.currentTime)
      const path = all.length ? Array.from({ length: 9 }, (_, step) => { for (const one of all) { one.pause(); one.currentTime = Number(one.effect!.getTiming().duration) * step / 8 } return below() }) : []
      all.forEach((one, index) => { one.currentTime = at[index]!; one.play() })
      log.rows.push({ id, motion, names: own.map(one => (one as CSSAnimation).animationName), durations: [...new Set(all.map(one => Number(one.effect!.getTiming().duration)))], running, changes: [...new Set(all.flatMap(one => (one.effect as KeyframeEffect).getKeyframes().flatMap(frame => Object.keys(frame))))].filter(key => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)).sort(), inner: row.firstElementChild!.getAnimations().map(one => (one as CSSAnimation).animationName), path })
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-motion'] })
})
const restBelow = (page: Page) => page.evaluate(() => { const next = document.querySelector('[data-testid=list-section-mine]')!.nextElementSibling!; return (next.querySelector('.list-section-head') ?? next).getBoundingClientRect().top })
const listLog = (page: Page) => page.evaluate(() => (window as unknown as { motionLog: ListLog }).motionLog)

async function newBot(page: Page): Promise<string> {
  const before = await page.evaluate(() => window.engram.botsList())
  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-new-bot').click()
  await expect.poll(async () => (await page.evaluate(() => window.engram.botsList())).length).toBe(before.length + 1)
  return (await page.evaluate(() => window.engram.botsList())).find(bot => !before.some(old => old.id === bot.id))!.id
}

test.afterEach(async () => {
  await closeTestApp(app); app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test('a new bot row slides in over the enter token while what is below moves down smoothly, then the mark clears', async () => {
  const page = await launch('none', seedVisualVault)
  await expect(page.locator('.list-row[data-motion]')).toHaveCount(0)
  expect(await page.evaluate(() => document.getAnimations().filter(one => one instanceof CSSAnimation && (one.effect as KeyframeEffect).target?.closest('.list-row') && !(one.effect as KeyframeEffect).target!.closest('.avatar')).map(one => `${(one as CSSAnimation).animationName} ${(one.effect as KeyframeEffect).target!.className}`))).toEqual([])
  await page.addStyleTag({ content: '.list-row-main { transition-duration: 3s }' })
  await watchList(page)
  const start = (await listLog(page)).frames.at(-1) ?? await restBelow(page)
  const id = await newBot(page), row = page.getByTestId(`list-row-${id}`)
  await expect(row).toBeVisible()
  await expect(row).not.toHaveAttribute('data-motion', /.*/, { timeout: 10_000 })
  const log = await listLog(page), enter = await token(page, '--motion-enter'), height = await token(page, '--row-height')
  expect(log.rows).toHaveLength(1)
  expect(log.rows[0]).toMatchObject({ id: `list-row-${id}`, motion: 'enter', names: ['enter-down'], durations: [enter], running: true, changes: ['opacity', 'transform'], inner: ['settle-current'] })
  const wash = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fill-settle-current'))
  const settleFill = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fill-settle'))
  const alpha = (value: string) => Number(value.match(/[\d.]+(?=\s*\))/)?.[0])
  expect(alpha(wash), wash).toBeLessThan(alpha(settleFill))
  const frames = log.frames.slice(log.frames.indexOf(start)), end = await restBelow(page)
  expect(end - start).toBeGreaterThanOrEqual(height)
  for (let at = 1; at < frames.length; at++) expect(frames[at]!, `frame ${at} never moves back up`).toBeGreaterThanOrEqual(frames[at - 1]!)
  const path = log.rows[0]!.path
  expect(path[0]!, 'the enter clock starts where the rows below were').toBeLessThanOrEqual(start + 3)
  expect(path.at(-1), 'the enter clock ends where the rows below land').toBe(end)
  for (let at = 1; at < path.length; at++) expect(path[at]!, `step ${at} of the enter clock never moves back up`).toBeGreaterThanOrEqual(path[at - 1]!)
  const between = new Set(path.filter(one => one > start + 3 && one < end - 1))
  expect(between.size, 'the rows below pass through positions in between instead of jumping').toBeGreaterThanOrEqual(3)
  expect(await row.evaluate(node => getComputedStyle(node).opacity)).toBe('1')
})

test('removing a friend plays the row exit under a head that leaves with it', async () => {
  let root = ''
  const key = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string
  const page = await launch('none', async (vault) => {
    root = vault
    await seedVisualVault(vault)
    await keepFriend(vaultPaths(vault), { key, bot: 'Kite', owner: 'Iris' }, 'active')
  })
  const friend = await page.evaluate(async () => (await window.engram.roomsList()).people.find(section => section.owner === 'Iris'))
  expect(friend?.rows).toHaveLength(1)
  const room = friend!.rows[0]!.room
  const row = page.getByTestId(`list-row-${room}`)
  await expect(row).toBeVisible()
  await page.evaluate(() => {
    const log: { row: string[]; inner: string[]; head: string[]; headMark: string; durations: number[] }[] = []
    ;(window as unknown as { leaveLog: typeof log }).leaveLog = log
    const names = (el: Element | null | undefined) => [...(el?.getAnimations() ?? [])].map(one => (one as CSSAnimation).animationName)
    new MutationObserver(() => {
      for (const node of document.querySelectorAll<HTMLElement>('.list-row[data-motion="leave"]')) {
        if (log.some(one => one.row.length)) return
        const head = node.closest('.list-section')?.querySelector('.list-section-head')
        log.push({ row: names(node), inner: names(node.firstElementChild), head: names(head), headMark: head?.getAttribute('data-motion') ?? '', durations: [...node.getAnimations()].map(one => Number(one.effect!.getTiming().duration)) })
      }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-motion'] })
  })
  await changeFriends(vaultPaths(root), (_friends, all) => { const at = all.findIndex(one => (one as { owner?: string }).owner === 'Iris'); if (at >= 0) all.splice(at, 1) })
  await sendEngramEvent(app!, { type: 'room:changed', room: '' })
  await expect.poll(() => page.evaluate(() => (window as unknown as { leaveLog: unknown[] }).leaveLog.length)).toBe(1)
  const motion = await page.evaluate(() => (window as unknown as { leaveLog: { row: string[]; inner: string[]; head: string[]; headMark: string; durations: number[] }[] }).leaveLog[0]!)
  expect(motion).toMatchObject({ row: ['exit-up'], inner: [], head: ['exit-up'], headMark: 'leave', durations: [await token(page, '--motion-slow')] })
  await expect(row).toHaveCount(0)
  await expect(page.getByText("Iris's bots")).toHaveCount(0)
})

test('while a new row comes in, stepping its motion frame by frame lays the page out on none of them', async () => {
  const page = await launch('none', seedVisualVault)
  await page.evaluate(() => {
    const held: Animation[] = []
    ;(window as unknown as { heldMotion: Animation[] }).heldMotion = held
    const seen = new MutationObserver(() => {
      if (!document.querySelector('.list-row[data-motion="enter"]')) return
      seen.disconnect()
      for (const one of document.getAnimations()) { one.pause(); if (!(one.effect as KeyframeEffect).target!.closest('.avatar')) held.push(one) }
    })
    seen.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-motion'] })
  })
  const id = await newBot(page)
  await expect(page.getByTestId(`list-row-${id}`)).toHaveAttribute('data-motion', 'enter')
  await expect(page.locator('.list-menu')).toHaveCount(0)
  await expect(page.getByTestId('bots-input')).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find(one => one.name === 'LayoutCount')!.value
  const step = (steps: number) => page.evaluate(async (steps) => {
    const { heldMotion } = window as unknown as { heldMotion: Animation[] }
    for (let at = 1; at <= steps; at++) {
      for (const one of heldMotion) one.currentTime = Number(one.effect!.getTiming().duration) * at / (steps + 1)
      await new Promise(done => requestAnimationFrame(done))
    }
    return heldMotion.length
  }, steps)
  await step(1)
  const before = await layouts()
  expect(await step(24)).toBeGreaterThanOrEqual(2)
  expect(await layouts() - before).toBeLessThan(12)
  await page.evaluate(() => { for (const one of document.getAnimations()) one.play() })
  await expect(page.getByTestId(`list-row-${id}`)).not.toHaveAttribute('data-motion', /.*/)
})

type Left = { cls: string; names: string[]; durations: number[]; sheet: string[]; changes: string[]; scrolled: number; quiet: boolean; hidden: boolean }
const watchLeft = (page: Page) => page.evaluate(() => {
  const log: Left[] = []
  ;(window as unknown as { leftLog: Left[] }).leftLog = log
  new MutationObserver(records => {
    for (const node of records.flatMap(record => [...record.addedNodes])) {
      if (!(node instanceof HTMLElement) || node.dataset['motion'] !== 'exit') continue
      const names = (all: Animation[]) => all.map(one => (one as CSSAnimation).animationName), all = node.getAnimations({ subtree: true }), sheet = node.querySelector(':scope > .sheet')
      log.push({
        cls: node.className, names: names(node.getAnimations()), durations: [...new Set(all.map(one => Number(one.effect!.getTiming().duration)))], sheet: names(sheet?.getAnimations() ?? []),
        changes: [...new Set(all.flatMap(one => (one.effect as KeyframeEffect).getKeyframes().flatMap(frame => Object.keys(frame))))].filter(key => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)).sort(),
        scrolled: node.querySelector('.settings-panel')?.scrollTop ?? 0, quiet: all.every(one => [node, sheet].includes((one.effect as KeyframeEffect).target as HTMLElement)), hidden: node.inert && node.getAttribute('aria-hidden') === 'true' && !node.querySelector('[data-testid], [id]') && !node.dataset['testid'],
      })
    }
  }).observe(document.body, { childList: true, subtree: true })
})
const left = (page: Page) => page.evaluate(() => (window as unknown as { leftLog: Left[] }).leftLog)

test('a menu, a sheet and the settings each leave with one short exit of their own that nothing can press, and under reduced motion they are gone at once', async () => {
  const page = await launch('none', seedVisualVault)
  await page.setViewportSize({ width: 1040, height: 560 })
  const fast = await token(page, '--motion-fast'), base = await token(page, '--motion')
  for (const reduced of [false, true]) {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await watchLeft(page)
    await page.getByTestId('list-plus').click()
    await expect(page.getByTestId('list-plus-menu')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('list-plus-menu')).toHaveCount(0)
    await expect(page.getByTestId('list-plus')).toBeFocused()
    await page.getByTestId('list-me').click()
    await expect(page.getByTestId('my-sheet')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('my-sheet')).toHaveCount(0)
    await expect(page.getByTestId('list-me')).toBeFocused()
    await page.getByTestId('list-settings').click()
    await expect(page.getByTestId('settings-view')).toBeVisible()
    const panel = page.locator('.settings-panel')
    await panel.evaluate(node => { node.scrollTop = 90 })
    expect(await panel.evaluate(node => node.scrollTop)).toBe(90)
    await page.getByTestId('sheet-close').click()
    await expect(page.getByTestId('settings-view')).toHaveCount(0)
    await page.getByTestId('bots-input-add').click()
    await expect(page.getByTestId('composer-menu')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('composer-menu')).toHaveCount(0)
    await expect(page.getByTestId('bots-input')).toBeFocused()
    await page.getByTestId('bots-input').pressSequentially('@')
    await expect(page.getByTestId('mention-list')).toBeVisible()
    await page.getByTestId('bots-input').press('Backspace')
    await expect(page.getByTestId('mention-list')).toHaveCount(0)
    const menu = { names: ['pop-out'], durations: [fast], sheet: [], changes: ['opacity', 'transform'], scrolled: 0, quiet: true, hidden: true }
    const sheet = { cls: 'sheet-scrim', names: ['fade-out'], durations: [base], sheet: ['sheet-out'], changes: ['opacity', 'transform'], quiet: true, hidden: true }
    expect(await left(page)).toEqual(reduced ? [] : [{ cls: 'list-menu', ...menu }, { ...sheet, scrolled: 0 }, { ...sheet, scrolled: 90 }, { cls: 'chat-add-menu', ...menu }, { cls: 'mention-list', ...menu }])
    await expect(page.locator('[data-motion="exit"]')).toHaveCount(0)
  }
})

test('a menu, a sheet or the settings opened again while the last one is still leaving is drawn once', async () => {
  const page = await launch('none', seedVisualVault)
  for (const [opener, view, close] of [['list-plus', '.list-menu', ''], ['list-me', '.sheet-scrim', '.sheet-close'], ['list-settings', '.sheet-scrim', '[data-testid=sheet-close]'], ['bots-input-add', '.chat-add-menu', '']] as const) {
    await page.getByTestId(opener).click()
    await expect(page.locator(view)).toHaveCount(1)
    if (opener === 'list-settings') await expect(page.getByTestId('settings-view')).toBeVisible()
    const drawn = await page.evaluate(async ([opener, view, close]) => {
      const press = async (selector: string) => {
        document.querySelector<HTMLElement>(selector)!.click()
        await new Promise(done => setTimeout(done))
        return [...document.querySelectorAll<HTMLElement>(view)].map(one => one.inert)
      }
      const again = `[data-testid="${opener}"]`
      return [await press(close || again), await press(again)]
    }, [opener, view, close] as const)
    expect(drawn, opener).toEqual([[true], [false]])
    await page.keyboard.press('Escape')
    await expect(page.locator(view)).toHaveCount(0)
  }
})

test('opening the list, switching tabs and searching mark no row', async () => {
  const page = await launch('none', seedVisualVault)
  await expect(page.locator('.list-row').first()).toBeVisible()
  await watchList(page)
  await page.getByTestId('list-tab-chats').click()
  await page.getByTestId('list-tab-people').click()
  await page.getByTestId('list-search').fill('o')
  await expect(page.locator('.list-row mark').first()).toBeVisible()
  await page.getByTestId('list-search').fill('')
  await expect(page.locator('.list-row mark')).toHaveCount(0)
  expect((await listLog(page)).rows).toEqual([])
  await expect(page.locator('.list-row[data-motion]')).toHaveCount(0)
})

test('with reduced motion a new row is there at once, fully visible, and nothing animates', async () => {
  const page = await launch('none', seedVisualVault)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await watchList(page)
  const id = await newBot(page), row = page.getByTestId(`list-row-${id}`)
  await expect(row).toBeVisible()
  await expect(row).not.toHaveAttribute('data-motion', /.*/)
  const log = await listLog(page), height = await token(page, '--row-height')
  expect(log.rows).toHaveLength(1)
  expect(log.rows[0]).toMatchObject({ motion: 'enter', names: [], running: false, inner: [] })
  expect(await page.evaluate(() => document.getAnimations().filter(one => Number(one.effect?.getComputedTiming().duration) > 1).length)).toBe(0)
  expect(await row.evaluate(node => ({ opacity: getComputedStyle(node).opacity, height: Math.round(node.getBoundingClientRect().height) }))).toEqual({ opacity: '1', height })
  expect(new Set(log.frames).size, 'what is below lands in one step').toBeLessThanOrEqual(2)
})

test('a reply that arrives in an open room rises in over the slow token while what the person sent is there at once, and reopening the room animates nothing', async () => {
  await launch('mock', async (vault) => {
    const paths = await initVault(vault, { git: false })
    await createNote(paths, { id: 'n-deploy-0001', body: '# Deploy procedure\n\nFully automated to production.' })
  })
  let room = await seededRoom(app!, 'Harbor desk')
  const id = decodeURIComponent(room.url().split('#room/')[1]!)
  await expect(room.locator('.bubble-turn.arrived')).toHaveCount(0)
  await room.evaluate(() => {
    const log: RoomLog = []
    ;(window as unknown as { motionLog: RoomLog }).motionLog = log
    new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue
        for (const one of [node, ...node.querySelectorAll<HTMLElement>('*')]) {
          if (!one.matches('.bubble-turn > :is(.bubble-msg, .bubble-caption, .activity-line)')) continue
          const all = one.getAnimations()
          log.push({ cls: one.className, turn: one.parentElement!.className, names: all.map(each => (each as CSSAnimation).animationName), durations: all.map(each => Number(each.effect!.getTiming().duration)) })
        }
      }
    }).observe(document.querySelector('[data-testid=bots-thread]')!, { childList: true, subtree: true })
  })
  const composer = room.getByTestId('bots-input')
  await composer.fill('What is our deploy procedure?')
  await composer.press('Enter')
  await expect(room.locator('.bubble-msg.assistant').last()).toContainText('Record this if you want it kept', { timeout: 30_000 })
  await expect(room.locator('.bubble-turn.live')).toHaveCount(0)
  const log = await room.evaluate(() => (window as unknown as { motionLog: RoomLog }).motionLog), slow = await token(room, '--motion-slow')
  const mine = log.find(one => one.cls.includes('user')), card = log.filter(one => one.cls.includes('assistant')).at(-1)
  expect(mine).toMatchObject({ names: [], durations: [] })
  expect(mine!.turn).toContain('arrived')
  expect(card).toMatchObject({ names: ['enter-up'], durations: [slow] })
  expect(card!.turn).toContain('arrived')
  await room.close()
  room = await roomWindow(app!, id)
  await expect(room.locator('.bubble-msg.assistant').last()).toContainText('Record this if you want it kept')
  await expect(room.locator('.bubble-turn.arrived')).toHaveCount(0)
  expect(await room.evaluate(() => document.querySelector('[data-testid=bots-thread]')!.getAnimations({ subtree: true }).filter(one => !(one.effect as KeyframeEffect).target?.closest('.avatar')).length)).toBe(0)
})

test('sending a draft of several lines draws the bubble whole above the input in its first frame, and the thread sinks into the room the input gave back by a transform, with the list beside it still', async () => {
  const list = await launch('mock', vault => initVault(vault, { git: false }))
  await newBot(list)
  const input = list.getByTestId('bots-input')
  await expect(input).toBeVisible()
  await input.fill(Array.from({ length: 40 }, (_, at) => `Crate ${at + 1} goes on the morning ferry.`).join('\n'))
  await input.press('Enter')
  await expect(list.locator('.bubble-msg.assistant').last()).toBeVisible({ timeout: 30_000 })
  await expect(list.locator('.bubble-turn.live')).toHaveCount(0)
  await settleAnimations(list)
  await input.fill(['Pack the crates by the quay.', 'Label each one.', 'Weigh them twice.', 'Send me the tally.'].join('\n'))
  const tall = await input.evaluate(node => node.getBoundingClientRect().height)
  await list.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))))
  await list.evaluate(() => {
    const thread = document.querySelector<HTMLElement>('[data-testid=bots-thread]')!, edge = () => Math.round(document.querySelector('.list-panel')!.getBoundingClientRect().right)
    const seen: Sent = { edges: [edge()] }
    ;(window as unknown as { sent: Sent }).sent = seen
    const frame = () => { seen.edges.push(edge()); if (seen.edges.length < 30) requestAnimationFrame(frame) }
    new MutationObserver((records, watch) => {
      const bubble = records.flatMap(record => [...record.addedNodes]).flatMap(node => node instanceof HTMLElement ? [node, ...node.querySelectorAll<HTMLElement>('*')] : []).find(node => node.matches('.bubble-msg.user'))
      if (!bubble) return
      watch.disconnect()
      const moves = thread.getAnimations().map(one => ({ duration: Number(one.effect!.getTiming().duration), changes: [...new Set((one.effect as KeyframeEffect).getKeyframes().flatMap(key => Object.keys(key).filter(name => !['offset', 'easing', 'composite', 'computedOffset'].includes(name))))], from: String((one.effect as KeyframeEffect).getKeyframes()[0]!['transform']) }))
      const box = bubble.getBoundingClientRect()
      seen.first = { opacity: getComputedStyle(bubble).opacity, own: bubble.getAnimations().length, height: box.height, bottom: box.bottom, input: document.querySelector('.bots-write')!.getBoundingClientRect().top, atFoot: thread.scrollHeight - thread.clientHeight - thread.scrollTop, moves }
      requestAnimationFrame(frame)
    }).observe(thread, { childList: true, subtree: true })
  })
  await input.press('Enter')
  await expect.poll(() => list.evaluate(() => (window as unknown as { sent: Sent }).sent.edges.length)).toBe(30)
  const sent = await list.evaluate(() => (window as unknown as { sent: Sent }).sent), slow = await token(list, '--motion-slow')
  const short = await input.evaluate(node => node.getBoundingClientRect().height), freed = Math.round(tall - short)
  expect(freed).toBeGreaterThan(40)
  expect(sent.first).toMatchObject({ opacity: '1', own: 0 })
  expect(sent.first!.atFoot).toBeLessThanOrEqual(1)
  expect(sent.first!.bottom).toBeLessThanOrEqual(sent.first!.input)
  expect(sent.first!.moves).toEqual([{ duration: slow, changes: ['transform'], from: `translateY(${-freed}px)` }])
  expect(new Set(sent.edges).size).toBe(1)
  await settleAnimations(list)
  expect(await list.locator('.bubble-msg.user').last().evaluate(node => node.getBoundingClientRect().height)).toBe(sent.first!.height)
})
