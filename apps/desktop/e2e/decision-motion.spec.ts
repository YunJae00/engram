import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault, resetBotsToV2, createBot, appendBotTurn, createTask, updateTask, listTasks, readBotTranscript, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { sendEngramEvent } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { visibleRows } from './peer-world.js'

type Left = { inert: boolean; hidden: string | null; name: string; duration: string; pointer: string; ids: number; focused: boolean; slot: string | null }
type Sample = { ghosts: number; live: number; over: number | null; tops: Record<string, number | null>; flow: Record<string, number | null>; gaps: Record<string, number | null> }
type Probe = { left: Left[]; entered: { name: string; duration: string }[]; sample(names: Record<string, string>): Sample }

const EXIT = '.decision-motion [data-motion="exit"]'
const GONE: Left = { inert: true, hidden: 'true', name: 'fade-out', duration: '0.22s', pointer: 'none', ids: 0, focused: false, slot: null }
const now = (ahead = 0) => new Date(Date.now() + ahead).toISOString()

async function world<T>(tag: string, seed: (paths: VaultPaths) => Promise<T>): Promise<{ paths: VaultPaths; app: ElectronApplication; seeded: T }> {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = await initVault(await mkdtemp(join(root, `decision-motion-${tag}-`)), { git: false })
  await resetBotsToV2(paths)
  const seeded = await seed(paths)
  const user = await mkdtemp(join(root, `decision-motion-${tag}-user-`))
  await writeFile(join(user, 'settings.json'), JSON.stringify({ uiLanguage: 'ko' }))
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: user, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1' },
  })
  const list = await listWindow(app, 60_000)
  await expect.poll(() => list.evaluate(() => window.engram.vaultReady()), { timeout: 60_000 }).toBe(true)
  return { paths, app, seeded }
}

async function room(app: ElectronApplication, id: string): Promise<Page> {
  const page = await roomWindow(app, id)
  await page.evaluate(() => {
    const exit = '.decision-motion [data-motion="exit"]'
    const probe: Probe = {
      left: [], entered: [],
      sample: names => ({
        ghosts: document.querySelectorAll(exit).length,
        live: [...document.querySelectorAll('.decision-motion .decision-card')].filter(card => !card.closest('[data-motion="exit"]')).length,
        over: (() => { const copy = document.querySelector(`${exit}[data-slot="overlay"]`), card = [...document.querySelectorAll('.decision-motion .decision-card')].find(one => !one.closest('[data-motion="exit"]')); return copy && card ? Math.round(Math.abs(copy.getBoundingClientRect().top - card.getBoundingClientRect().top) + Math.abs(copy.getBoundingClientRect().left - card.getBoundingClientRect().left)) : null })(),
        tops: Object.fromEntries(Object.entries(names).map(([name, selector]) => [name, document.querySelector(selector)?.getBoundingClientRect().top ?? null])),
        gaps: Object.fromEntries(Object.entries(names).map(([name, selector]) => {
          const card = document.querySelector(selector), turn = [...document.querySelectorAll('.bots-thread .bubble-turn')].at(-1)
          return [name, card && turn ? Math.round(card.getBoundingClientRect().top - turn.getBoundingClientRect().bottom) : null]
        })),
        flow: Object.fromEntries(Object.entries(names).map(([name, selector]) => {
          const card = document.querySelector<HTMLElement>(selector), thread = card?.closest<HTMLElement>('.bots-thread')
          return [name, card && thread ? Math.round(card.getBoundingClientRect().top - thread.getBoundingClientRect().top + thread.scrollTop) : null]
        })),
      }),
    }
    Object.assign(window, { probe })
    const met = new WeakSet<Node>()
    new MutationObserver(changes => {
      for (const change of changes) for (const node of change.addedNodes) {
        if (!(node instanceof HTMLElement)) continue
        const style = getComputedStyle(node)
        if (node.dataset['motion'] === 'enter') probe.entered.push({ name: style.animationName, duration: style.animationDuration })
        for (const card of node.querySelectorAll<HTMLElement>('.decision-card[data-motion="enter"]')) probe.entered.push({ name: getComputedStyle(card).animationName, duration: getComputedStyle(card).animationDuration })
        if (node.dataset['motion'] !== 'exit' || met.has(node)) continue
        met.add(node)
        const button = node.querySelector('button')
        button?.focus()
        button?.click()
        probe.left.push({ inert: node.hasAttribute('inert'), hidden: node.getAttribute('aria-hidden'), name: style.animationName, duration: style.animationDuration, pointer: style.pointerEvents, ids: node.querySelectorAll('[data-testid], [id]').length + Number(node.hasAttribute('data-testid')), focused: !!button && document.activeElement === button, slot: node.getAttribute('data-slot') })
      }
    }).observe(document.body, { childList: true, subtree: true })
  })
  return page
}

const probed = <T>(page: Page, read: (probe: Probe) => T): Promise<T> => page.evaluate(`(${read.toString()})(window.probe)`) as Promise<T>
const left = (page: Page) => probed(page, probe => probe.left)

async function through(page: Page, names: Record<string, string>, act: () => Promise<unknown>): Promise<{ before: Sample; during: Sample[]; after: Sample }> {
  const sample = () => page.evaluate(`window.probe.sample(${JSON.stringify(names)})`) as Promise<Sample>
  await expect.poll(() => page.evaluate(() => { const thread = document.querySelector('.bots-thread')!; return Math.round(thread.scrollHeight - thread.clientHeight - thread.scrollTop) })).toBe(0)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const before = await sample()
  expect(before.ghosts).toBe(0)
  await act()
  const during: Sample[] = []
  for (const until = Date.now() + 10_000; Date.now() < until;) {
    const one = await sample()
    if (one.ghosts) during.push(one)
    else if (during.length) return { before, during, after: one }
  }
  throw new Error(`no leaving copy was seen and removed: ${JSON.stringify(during.length)}`)
}

const asks = async (paths: VaultPaths, app: ElectronApplication, bot: string, question: string, options: string[], ahead = 0) => {
  await appendBotTurn(paths, bot, { role: 'assistant', text: question, options, at: now(ahead) })
  await sendEngramEvent(app, { type: 'room:changed', room: bot })
}
const composerFocused = (page: Page) => page.evaluate(() => document.activeElement === document.querySelector('.bots-chat textarea'))
const longAnimations = (page: Page) => page.evaluate(() => document.getAnimations().filter(one => (one.effect?.getComputedTiming().duration as number) > 1).length)

async function approvalRoom(paths: VaultPaths, name: string, ids: string[], options?: string[]): Promise<{ bot: string; task: string }> {
  const bot = await createBot(paths, { name })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '두 군데 다 눌러줘', at: now() })
  if (options) await appendBotTurn(paths, bot.id, { role: 'assistant', text: '어느 쪽부터 누를까요?', options, at: now(1) })
  const task = await createTask(paths, `Press for ${name}`, bot.id)
  await updateTask(paths, task.id, value => {
    value.state = 'waiting'
    for (const id of ids) value.approvals.push({ id, words: `Confirm ${id}`, url: `https://example.test/${id}`, host: 'example.test', at: now() })
  })
  return { bot: bot.id, task: task.id }
}
const answers = async (paths: VaultPaths, task: string) => (await listTasks(paths)).find(one => one.id === task)!.approvals.map(one => one.answer)

test('each approval card is its own row and settles where it stood as one line, with no leaving copy, also under reduced motion', async () => {
  const { paths, app, seeded } = await world('approval', async made => ({
    mixed: await approvalRoom(made, 'Motion fixture', ['first', 'second'], ['왼쪽부터', '오른쪽부터']),
    pair: await approvalRoom(made, 'Pair fixture', ['third', 'fourth']),
    calm: await approvalRoom(made, 'Calm fixture', ['fifth', 'sixth']),
  }))
  const asked = (id: string) => `카드:“Confirm ${id}” 눌러도 될까요?`
  const settled = (id: string, fate: string) => `결정:“Confirm ${id}” 눌러도 될까요? · ${fate}`
  const flowOf = (page: Page, selector: string) => page.evaluate(s => {
    const node = document.querySelector<HTMLElement>(s)!
    let above = node.previousElementSibling
    while (above && getComputedStyle(above).display === 'contents') above = above.lastElementChild ?? above.previousElementSibling
    return { above: above?.textContent ?? null, gap: Math.round(node.getBoundingClientRect().top - above!.getBoundingClientRect().bottom) }
  }, selector)
  try {
    const page = await room(app, seeded.mixed.bot)
    const thread = page.getByTestId('bots-thread')
    await expect(page.getByTestId('task-approvals')).toHaveCount(2)
    await expect(page.getByTestId('choices').locator('.decision-card')).toHaveCount(1)
    await expect.poll(() => visibleRows(thread)).toEqual(['나:두 군데 다 눌러줘', '봇:어느 쪽부터 누를까요?', asked('first'), asked('second')])
    const firstAt = await flowOf(page, '[data-testid=task-approvals]:has([data-testid=task-approval-first])')
    await page.getByTestId('task-approval-first').locator('button.secondary').first().click()
    await expect.poll(() => visibleRows(thread)).toEqual(['나:두 군데 다 눌러줘', '봇:어느 쪽부터 누를까요?', settled('first', '거절함'), asked('second')])
    expect(await flowOf(page, '[data-testid=card-line-first]')).toEqual(firstAt)
    await expect(page.getByTestId('choices').locator('.decision-card')).toHaveCount(1)
    await expect(page.locator(EXIT)).toHaveCount(0)
    expect(await left(page)).toEqual([])
    await expect.poll(() => answers(paths, seeded.mixed.task)).toEqual(['decline', undefined])

    const two = await room(app, seeded.pair.bot)
    const pair = two.getByTestId('bots-thread')
    await expect.poll(() => visibleRows(pair)).toEqual(['나:두 군데 다 눌러줘', asked('third'), asked('fourth')])
    const thirdAt = await flowOf(two, '[data-testid=task-approvals]:has([data-testid=task-approval-third])')
    await two.getByTestId('task-approval-fourth').locator('button.secondary').first().click()
    await expect.poll(() => visibleRows(pair)).toEqual(['나:두 군데 다 눌러줘', asked('third'), settled('fourth', '거절함')])
    expect(await flowOf(two, '[data-testid=task-approvals]:has([data-testid=task-approval-third])')).toEqual(thirdAt)
    await two.getByTestId('task-approval-third').locator('button.secondary').first().click()
    await expect.poll(() => visibleRows(pair)).toEqual(['나:두 군데 다 눌러줘', settled('third', '거절함'), settled('fourth', '거절함')])
    expect(await flowOf(two, '[data-testid=card-line-third]')).toEqual(thirdAt)
    expect(await left(two)).toEqual([])
    await expect.poll(() => answers(paths, seeded.pair.task)).toEqual(['decline', 'decline'])

    const still = await room(app, seeded.calm.bot)
    const calm = still.getByTestId('bots-thread')
    await still.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(() => visibleRows(calm)).toEqual(['나:두 군데 다 눌러줘', asked('fifth'), asked('sixth')])
    await still.getByTestId('task-approval-fifth').locator('button.secondary').first().click()
    await expect.poll(() => visibleRows(calm)).toEqual(['나:두 군데 다 눌러줘', settled('fifth', '거절함'), asked('sixth')])
    expect(await longAnimations(still)).toBe(0)
    await still.getByTestId('task-approval-sixth').locator('button.primary').click()
    await expect.poll(() => visibleRows(calm)).toEqual(['나:두 군데 다 눌러줘', settled('fifth', '거절함'), settled('sixth', '허용함')])
    expect(await left(still)).toEqual([])
    expect(await longAnimations(still)).toBe(0)
    await expect.poll(() => answers(paths, seeded.calm.task)).toEqual(['decline', 'approve'])
  } finally { await app.close() }
})

test('a choice card enters on the token without taking the keyboard, and leaves by click or a number key pressed inside it as an inert copy with focus back in the composer', async () => {
  const asker = async (made: VaultPaths, name: string, text: string) => { const bot = await createBot(made, { name }); await appendBotTurn(made, bot.id, { role: 'user', text, at: now() }); return bot }
  const { paths, app, seeded } = await world('choice', async made => ({ click: await asker(made, 'Choice click', '수영 강습 시간 잡아줘'), key: await asker(made, 'Choice key', '수영 강습 시간 잡아줘'), calm: await asker(made, 'Choice calm', '회의실 잡아줘') }))
  try {
    for (const [way, picked] of [['click', '저녁 일곱 시'], ['key', '오후 두 시']] as const) {
      const bot = seeded[way]
      const page = await room(app, bot.id)
      await expect(page.getByTestId('choices')).toHaveCount(0)
      await asks(paths, app, bot.id, '몇 시 반으로 할까요?', ['오후 두 시', '저녁 일곱 시'], 1)
      const card = page.getByTestId('choices').locator('.decision-card')
      await expect(card).toHaveCount(1)
      expect(await probed(page, probe => probe.entered)).toEqual([{ name: 'fade-in', duration: '0.22s' }])
      expect(await composerFocused(page)).toBe(true)
      await page.keyboard.type('1번 말고 3시')
      await expect(page.getByTestId('bots-input')).toHaveValue('1번 말고 3시')
      await expect(card).toHaveCount(1)
      await page.getByTestId('bots-input').fill('')
      if (way === 'key') await card.locator('button').first().focus()
      const names = { choice: '[data-testid=choices] .decision-card' }
      const exit = await through(page, names, () => way === 'click' ? card.locator('button').nth(1).click() : page.keyboard.press('1'))
      expect(exit.during.every(one => one.live === 0)).toBe(true)
      expect(await left(page)).toEqual([GONE])
      await expect(page.getByTestId('choices')).toHaveCount(0)
      await expect(page.locator(EXIT)).toHaveCount(0)
      expect(await composerFocused(page)).toBe(true)
      await expect.poll(async () => (await readBotTranscript(paths, bot.id)).filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['수영 강습 시간 잡아줘', picked])
    }
    const calm = seeded.calm
    const still = await room(app, calm.id)
    await still.emulateMedia({ reducedMotion: 'reduce' })
    await asks(paths, app, calm.id, '어느 층으로 할까요?', ['삼 층', '오 층'], 1)
    await expect(still.getByTestId('choices').locator('.decision-card')).toHaveCount(1)
    expect(await longAnimations(still)).toBe(0)
    await still.getByTestId('choices').locator('button').first().focus()
    await still.keyboard.press('2')
    await expect(still.getByTestId('choices')).toHaveCount(0)
    expect(await left(still)).toEqual([])
    expect(await longAnimations(still)).toBe(0)
    expect(await composerFocused(still)).toBe(true)
  } finally { await app.close() }
})

test('a question asked again while its old card is leaving mounts one fresh live card that never moves, over an inert copy', async () => {
  const { paths, app, seeded: bot } = await world('reask', async made => {
    const one = await createBot(made, { name: 'Choice again' })
    await appendBotTurn(made, one.id, { role: 'user', text: '점심 어디서 먹을까', at: now() })
    await appendBotTurn(made, one.id, { role: 'assistant', text: '어디가 좋으세요?', options: ['국수집', '백반집'], at: now(1) })
    return one
  })
  try {
    const page = await room(app, bot.id)
    const live = page.getByTestId('choices')
    await expect(live.locator('.decision-card')).toHaveCount(1)
    const first = await live.getAttribute('data-decision')
    const names = { choice: '[data-testid=choices] .decision-card' }
    const again = await through(page, names, async () => {
      await appendBotTurn(paths, bot.id, { role: 'user', text: '잘 모르겠어', at: now(2) })
      await asks(paths, app, bot.id, '어디가 좋으세요?', ['국수집', '백반집'], 3)
    })
    expect(again.during.length).toBeGreaterThanOrEqual(3)
    for (const one of again.during) {
      expect(one.ghosts).toBe(1)
      expect(one.live).toBe(1)
      expect(one.gaps['choice']).toBe(again.before.gaps['choice'])
      expect(one.over).toBe(0)
    }
    expect(again.after.live).toBe(1)
    expect(again.after.gaps['choice']).toBe(again.before.gaps['choice'])
    expect(await left(page)).toEqual([{ ...GONE, slot: 'overlay' }])
    expect(await live.getAttribute('data-decision')).not.toBe(first)
    await expect(live.locator('button').first()).toBeEnabled()
    await live.locator('button').first().click()
    await expect.poll(async () => (await readBotTranscript(paths, bot.id)).filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['점심 어디서 먹을까', '잘 모르겠어', '국수집'])
  } finally { await app.close() }
})

test('two identical questions stored in the same millisecond are two cards: answering the first leaves the second showing and answerable, also after the room loads again', async () => {
  const at = now()
  const question = { role: 'assistant' as const, text: '어느 요일이 좋으세요?', options: ['토요일', '일요일'], at }
  const { paths, app, seeded: bot } = await world('twin', async made => {
    const one = await createBot(made, { name: 'Choice twin' })
    await appendBotTurn(made, one.id, { role: 'user', text: '모임 요일 정해줘', at })
    await appendBotTurn(made, one.id, question)
    return one
  })
  try {
    const page = await room(app, bot.id)
    const live = page.getByTestId('choices')
    await expect(live.locator('.decision-card')).toHaveCount(1)
    const first = await live.getAttribute('data-decision')
    await live.locator('button').first().click()
    await expect(live).toHaveCount(0)
    await expect.poll(async () => { const turns = await readBotTranscript(paths, bot.id); return turns.at(-1)?.role === 'assistant' && turns.some(turn => turn.role === 'user' && turn.text === '토요일') }, { timeout: 30_000 }).toBe(true)
    await appendBotTurn(paths, bot.id, question)
    await sendEngramEvent(app, { type: 'room:changed', room: bot.id })
    await expect(live.locator('.decision-card')).toHaveCount(1)
    const second = await live.getAttribute('data-decision')
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
    const stored = (await readBotTranscript(paths, bot.id)).filter(turn => turn.options?.length)
    expect(stored.map(turn => [turn.text, turn.at])).toEqual([[question.text, at], [question.text, at]])
    await page.reload()
    await expect(live.locator('.decision-card')).toHaveCount(1)
    expect(await live.getAttribute('data-decision')).toBe(second)
    await live.locator('button').nth(1).click()
    await expect(live).toHaveCount(0)
    await expect.poll(async () => (await readBotTranscript(paths, bot.id)).filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['모임 요일 정해줘', '토요일', '일요일'])
  } finally { await app.close() }
})
