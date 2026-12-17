import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { generateKeyPairSync } from 'node:crypto'
import { changeFriends, createNote, initVault, keepFriend, vaultPaths } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, seededRoom, sendEngramEvent } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const MOCK_DIR = fileURLToPath(new URL('../../../fixtures/mock-responses', import.meta.url))
let app: ElectronApplication | undefined
const dirs: string[] = []

type Seen = { id: string; motion: string; names: string[]; durations: number[]; running: boolean; layered: boolean; inner: string[]; path: number[] }
type ListLog = { frames: number[]; rows: Seen[] }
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
  const below = () => document.querySelector('[data-testid=list-section-mine]')!.nextElementSibling!.getBoundingClientRect().top
  const frame = () => { log.frames.push(below()); requestAnimationFrame(frame) }
  requestAnimationFrame(frame)
  new MutationObserver(() => {
    for (const row of document.querySelectorAll<HTMLElement>('.list-row[data-motion]')) {
      const id = row.dataset.testid!, motion = row.dataset.motion!
      if (log.rows.some(one => one.id === id && one.motion === motion)) continue
      const all = row.getAnimations(), running = all.some(one => one.playState === 'running'), at = all.map(one => one.currentTime)
      const path = all.length ? Array.from({ length: 9 }, (_, step) => { for (const one of all) { one.pause(); one.currentTime = Number(one.effect!.getTiming().duration) * step / 8 } return below() }) : []
      all.forEach((one, index) => { one.currentTime = at[index]!; one.play() })
      log.rows.push({ id, motion, names: all.map(one => (one as CSSAnimation).animationName), durations: all.map(one => Number(one.effect!.getTiming().duration)), running, layered: all.some(one => (one.effect as KeyframeEffect).getKeyframes().some(frame => 'opacity' in frame || 'transform' in frame)), inner: row.firstElementChild!.getAnimations().map(one => (one as CSSAnimation).animationName), path })
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-motion'] })
})
const restBelow = (page: Page) => page.evaluate(() => document.querySelector('[data-testid=list-section-mine]')!.nextElementSibling!.getBoundingClientRect().top)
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

test('a new bot row opens its space and slides in over the enter token while what is below moves down smoothly, then the mark clears', async () => {
  const page = await launch('none', seedVisualVault)
  await expect(page.locator('.list-row[data-motion]')).toHaveCount(0)
  expect(await page.evaluate(() => document.getAnimations().filter(one => one instanceof CSSAnimation && (one.effect as KeyframeEffect).target?.closest('.list-row') && !(one.effect as KeyframeEffect).target!.closest('.avatar')).map(one => `${(one as CSSAnimation).animationName} ${(one.effect as KeyframeEffect).target!.className}`))).toEqual([])
  await watchList(page)
  const start = (await listLog(page)).frames.at(-1) ?? await restBelow(page)
  const id = await newBot(page), row = page.getByTestId(`list-row-${id}`)
  await expect(row).toBeVisible()
  await expect(row).not.toHaveAttribute('data-motion', /.*/, { timeout: 10_000 })
  const log = await listLog(page), enter = await token(page, '--motion-enter'), height = await token(page, '--row-height')
  expect(log.rows).toHaveLength(1)
  expect(log.rows[0]).toMatchObject({ id: `list-row-${id}`, motion: 'enter', names: ['enter-row'], durations: [enter], running: true, layered: false, inner: ['enter-down', 'settle-current'] })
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
  expect(motion).toMatchObject({ row: ['enter-row'], inner: ['exit-up'], head: ['exit-up'], headMark: 'leave', durations: [await token(page, '--motion-slow')] })
  await expect(row).toHaveCount(0)
  await expect(page.getByText("Iris's bots")).toHaveCount(0)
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

test('a turn that arrives in an open room rises in over the slow token, and reopening the room animates nothing', async () => {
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
  expect(mine).toMatchObject({ names: ['enter-up'], durations: [slow] })
  expect(mine!.turn).toContain('arrived')
  expect(card).toMatchObject({ names: ['enter-up'], durations: [slow] })
  expect(card!.turn).toContain('arrived')
  await room.close()
  room = await roomWindow(app!, id)
  await expect(room.locator('.bubble-msg.assistant').last()).toContainText('Record this if you want it kept')
  await expect(room.locator('.bubble-turn.arrived')).toHaveCount(0)
  expect(await room.evaluate(() => document.querySelector('[data-testid=bots-thread]')!.getAnimations({ subtree: true }).filter(one => !(one.effect as KeyframeEffect).target?.closest('.avatar')).length)).toBe(0)
})
