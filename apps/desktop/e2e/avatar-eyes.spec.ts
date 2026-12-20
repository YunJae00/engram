import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBot, initVault } from 'core'
import { AVATAR_EYES, AVATAR_SHAPES } from '../src/renderer/src/components/Avatar.js'
import { BOT_STATES } from '../src/shared/bot-state.js'
import { closeTestApp, windowPng, windowSize } from './navigation.js'
import { listWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const SHOTS = join(TMP, 'factory', 'sessions', 'parity', 'shots', 'impl')
const CELLS = AVATAR_SHAPES.flatMap((d, shape) => AVATAR_EYES[shape]!.map(([x, y]) => ({ d, x, y })))

let app: ElectronApplication | undefined
const dirs: string[] = []
test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function sheet(): Promise<Page> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-eyes-')), profile = await mkdtemp(join(TMP, 'e2e-eyes-profile-'))
  dirs.push(vault, profile)
  const paths = await initVault(vault, { git: false })
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1' },
  })
  const page = await listWindow(app)
  await expect(page.getByTestId('list-window')).toBeVisible()
  const bot = await createBot(paths, { name: 'Desk' })
  await expect(page.getByTestId(`list-row-${bot.id}`).locator('.avatar[data-face="character"]')).toHaveCount(1)
  await windowSize(app, page, 1560, 1000)
  await page.evaluate(({ id, cells, states }) => {
    const template = document.querySelector(`[data-testid="list-row-${id}"] .avatar[data-face="character"]`)!
    const make = (cell: { d: string; x: number; y: number }, state: string, size: number, hue: number) => {
      const one = template.cloneNode(true) as HTMLElement
      Object.assign(one.dataset, { state, size: String(size), hue: String(hue) })
      delete one.dataset['motion']
      delete one.dataset['away']
      one.querySelector('.avatar-coat')!.setAttribute('d', cell.d)
      one.querySelectorAll('.avatar-lid').forEach((lid, side) => { lid.setAttribute('x', String(cell.x - 16 + 20 * side)); lid.setAttribute('y', String(cell.y - 11)) })
      one.querySelector<HTMLElement>('.avatar-body')!.style.setProperty('--avatar-eye', `${cell.x}% ${(10 * cell.y + 44) / 10}%`)
      return one.outerHTML
    }
    const rows = cells.map((cell, row) => `<div style="display: flex; gap: 14px; align-items: center; margin-bottom: 10px">${states.map(state => make(cell, state, 72, row % 8)).join('')}<span style="width: 10px"></span>${states.map(state => make(cell, state, 20, row % 8)).join('')}</div>`).join('')
    const strip = `<div id="strip" style="display: flex; gap: 8px; margin-top: 16px">${Array.from({ length: 12 }, () => make(cells[0]!, 'idle', 72, 5)).join('')}</div>`
    const probes = `<div id="probes">${states.map(state => `<span id="probe-${state}">${make(cells[0]!, state, 72, 5)}</span>`).join('')}<span id="switch">${make(cells[0]!, 'idle', 72, 5)}</span></div>`
    const board = document.createElement('div')
    board.id = 'eyes'
    board.setAttribute('style', 'position: fixed; inset: 0; z-index: 99; overflow: hidden; display: grid; grid-template-columns: 1fr 1fr; align-content: start; padding: 12px; background: var(--bg-window); color: var(--text); font: 11px var(--font)')
    board.innerHTML = rows + strip + probes
    document.body.append(board)
  }, { id: bot.id, cells: CELLS, states: [...BOT_STATES] })
  return page
}

const at = (page: Page, selector: string, progress: number) => page.evaluate(async ({ selector, progress }) => {
  const all = document.querySelector(selector)!.getAnimations({ subtree: true })
  for (const one of all) one.pause()
  await Promise.all(all.map(one => one.ready))
  for (const one of all) {
    const cycle = Number(one.effect!.getComputedTiming().duration)
    one.currentTime = ((progress * cycle + Number(one.effect!.getTiming().delay ?? 0)) % cycle + cycle) % cycle
  }
}, { selector, progress })

const matrix = (page: Page, selector: string) => page.evaluate(selector => {
  const value = getComputedStyle(document.querySelector(selector)!).transform
  return value === 'none' ? [1, 0, 0, 1, 0, 0] : value.slice(7, -1).split(',').map(Number)
}, selector)

test('every shape and eye anchor in every state keeps two upright eyes, the blink closes and the gaze jumps where the keyframes say, a state change only eases the pose, and reduced motion leaves six still faces', async () => {
  const page = await sheet()
  const board = page.locator('#eyes')
  await expect(board.locator('.avatar[data-face="character"]')).toHaveCount(CELLS.length * BOT_STATES.length * 2 + 12 + BOT_STATES.length + 1)
  expect(new Set(await board.locator('.avatar-hop > *').evaluateAll(parts => parts.map(part => `${part.localName}.${part.getAttribute('class') ?? ''}`)))).toEqual(new Set(['svg.', 'span.avatar-look']))
  expect(new Set(await board.locator('.avatar-scan > *').evaluateAll(parts => parts.map(part => `${part.localName}.${part.getAttribute('class')}`)))).toEqual(new Set(['svg.avatar-eyes']))
  expect(await board.locator('.avatar-lid').evaluateAll(lids => lids.filter(lid => lid.getAttribute('transform') !== null).length)).toBe(0)
  for (const state of BOT_STATES) await expect(board.locator(`#probe-${state} .avatar-look`)).toHaveCSS('opacity', state === 'blocked' ? '0' : '1')

  const names = await page.evaluate(() => document.querySelector('#probe-idle .avatar')!.getAnimations({ subtree: true }).map(one => (one as CSSAnimation).animationName).sort())
  expect(names).toEqual(['avatar-blink', 'avatar-bob', 'avatar-breathe', 'avatar-gaze', 'avatar-scan'])

  await at(page, '#probe-idle', 0.2155)
  const shut = await matrix(page, '#probe-idle .avatar-eyes')
  expect(shut[3]!).toBeCloseTo(0.1, 2)
  expect(shut[0]!).toBeCloseTo(1.12, 2)
  await at(page, '#probe-idle', 0.3)
  expect((await matrix(page, '#probe-idle .avatar-gaze')).slice(4).map(value => Math.round(value * 10) / 10)).toEqual([-2.9, 0.7])
  expect((await matrix(page, '#probe-idle .avatar-eyes'))[3]!).toBeCloseTo(1, 2)
  await at(page, '#probe-thinking', 0.3)
  expect((await matrix(page, '#probe-thinking .avatar-gaze')).slice(4).map(value => Math.round(value * 10) / 10)).toEqual([-1.1, 0.3])
  expect((await matrix(page, '#probe-thinking .avatar-look')).slice(4).map(value => Math.round(value * 10) / 10)).toEqual([2.2, -2.9])
  await at(page, '#probe-working', 0.02)
  expect((await matrix(page, '#probe-working .avatar-look'))[3]!).toBeCloseTo(0.92, 2)
  expect((await matrix(page, '#probe-working .avatar-look')).slice(4).map(value => Math.round(value * 10) / 10)).toEqual([0, 3.6])
  await at(page, '#probe-done', 0.02)
  expect((await matrix(page, '#probe-done .avatar-look'))[3]!).toBeCloseTo(0.6, 2)
  for (const state of BOT_STATES) for (const part of ['.avatar-look', '.avatar-gaze', '.avatar-scan', '.avatar-eyes']) expect((await matrix(page, `#probe-${state} ${part}`)).slice(1, 3), `${state} ${part} stands upright`).toEqual([0, 0])

  for (let frame = 0; frame < 12; frame++) await at(page, `#strip > .avatar:nth-child(${frame + 1})`, 0.2125 + frame * 0.03 / 19)
  for (let row = 1; row <= CELLS.length; row++) await at(page, `#eyes > div:nth-child(${row})`, 0)
  await mkdir(SHOTS, { recursive: true })
  await windowPng(app!, page.locator('#strip'), join(SHOTS, 'eyes-blink-strip.png'))
  await page.locator('#probes').evaluate(node => { node.style.display = 'none' })
  await page.evaluate(() => { document.querySelector<HTMLElement>('#strip')!.style.display = 'none' })
  await windowPng(app!, page, join(SHOTS, 'eyes-sheet-light.png'))
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
  await windowSize(app!, page, 1560, 1001)
  await windowPng(app!, page, join(SHOTS, 'eyes-sheet-dark.png'))
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light'; document.querySelector<HTMLElement>('#probes')!.style.display = '' })

  const switched = await page.evaluate(async () => {
    const one = document.querySelector<HTMLElement>('#switch .avatar')!
    const loops = one.getAnimations({ subtree: true })
    const steps: { state: string; transition: boolean; cancelled: number; eyes: string }[] = []
    for (const state of ['thinking', 'working', 'done', 'idle']) {
      one.dataset['state'] = state
      const look = one.querySelector('.avatar-look')!
      steps.push({ state, transition: look.getAnimations().some(anim => anim instanceof CSSTransition && anim.transitionProperty === 'transform'), cancelled: loops.filter(anim => anim.playState === 'idle').length, eyes: getComputedStyle(look).opacity })
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    }
    return steps
  })
  expect(switched).toEqual([
    { state: 'thinking', transition: true, cancelled: 0, eyes: '1' },
    { state: 'working', transition: true, cancelled: 0, eyes: '1' },
    { state: 'done', transition: true, cancelled: 0, eyes: '1' },
    { state: 'idle', transition: true, cancelled: 0, eyes: '1' },
  ])

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(() => page.evaluate(() => document.querySelector('#probes')!.getAnimations({ subtree: true }).length)).toBe(0)
  const still = await page.evaluate(states => states.map(state => {
    const one = document.querySelector(`#probe-${state}`)!
    return `${getComputedStyle(one.querySelector('.avatar-look')!).transform}|${getComputedStyle(one.querySelector('.avatar-look')!).opacity}|${getComputedStyle(one.querySelector('.avatar-eyes')!).transform}`
  }), [...BOT_STATES])
  expect(new Set(still).size).toBe(BOT_STATES.length)
})
