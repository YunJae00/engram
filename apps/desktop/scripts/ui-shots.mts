import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, createTask, initVault, keepFriend, loadBots, ownerCard, PERSON_MEMORY, recordFacts, resetBotsToV2, shareItem, updateTask, type VaultPaths } from 'core'
import { updateBot } from 'core/src/bots'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listWindow, roomWindow } from '../e2e/room-window.mjs'
import { pngFrame } from '../../../scripts/verify-scenarios/lib/frame-fixture.mjs'

type Turn = { role: 'user' | 'assistant'; text: string; progress?: boolean }
type Fixture = { name: string; turns: Turn[]; frame?: string; ask?: string; friend?: string; state?: string }

const DESKTOP = fileURLToPath(new URL('..', import.meta.url))
const FIXTURES = join(DESKTOP, 'e2e/fixtures/ui-shots')
const out = resolve(process.argv[2] ?? join(DESKTOP, '../../tmp/ui-shots'))
const only = process.argv[3]
type Size = readonly [label: string, width: number, height: number]
const SIZES: readonly Size[] = [['-wide', 1040, 720], ['-narrow', 440, 680]]
const MAIN: readonly Size[] = [['', 1040, 720]], BROWSER: readonly Size[] = [['', 1500, 900]], LIST: readonly Size[] = [['', 380, 640]], ROOM: readonly Size[] = [['', 440, 680]]
const THEMES = ['light', 'dark'] as const

const fixtures = new Map<string, Fixture>()
for (const file of (await readdir(FIXTURES)).filter(one => one.endsWith('.json')).sort()) fixtures.set(basename(file, '.json'), JSON.parse(await readFile(join(FIXTURES, file), 'utf8')) as Fixture)

await mkdir(out, { recursive: true })
let app: ElectronApplication

async function scratch(): Promise<{ paths: VaultPaths; userData: string; launch(): Promise<void> }> {
  const tmp = await mkdtemp(join(out, 'run-'))
  const vault = join(tmp, 'vault')
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const userData = join(tmp, 'profile')
  await mkdir(userData, { recursive: true })
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'ko', theme: 'light', onboarded: true, personName: '윤재' }))
  return { paths, userData, launch: async () => {
    app = await electron.launch({
      args: [join(DESKTOP, 'out/main/index.js'), '--no-sandbox'],
      env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_ENGINE: 'mock', ENGRAM_TEST_HANG_CHAT: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1' },
    })
  } }
}

async function friendRoom(paths: VaultPaths, bot: string, owner: string): Promise<string> {
  const friend = await keepFriend(paths, { key: randomBytes(32).toString('base64url'), bot, owner }, 'active')
  if ('refused' in friend) throw new Error(friend.refused)
  return `friend-${friend.id.slice(0, 16)}`
}

async function size(page: Page, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [url, w, h]) => {
    const win = BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!
    win.setMinimumSize(320, 320)
    win.setContentSize(w, h)
  }, [page.url(), width, height] as const)
  await page.waitForFunction(([w, h]) => window.innerWidth === w && window.innerHeight === h, [width, height] as const)
}

async function shoot(page: Page, name: string, sizes: readonly Size[] = SIZES): Promise<void> {
  for (const [label, width, height] of sizes) {
    if (width) await size(page, width, height)
    for (const theme of THEMES) {
      await page.evaluate(one => { document.documentElement.dataset['theme'] = one }, theme)
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(350)
      const png = await app.evaluate(async ({ BrowserWindow }, url) => (await BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'), page.url())
      await writeFile(join(out, `${name}${label}-${theme}.png`), Buffer.from(png, 'base64'))
    }
  }
}

async function roomShots(): Promise<void> {
  const { paths, launch } = await scratch()
  const rooms = new Map<string, string>()
  const started = Date.now() - 40 * 60_000
  for (const [id, fixture] of fixtures) {
    const room = fixture.friend ? await friendRoom(paths, fixture.name, fixture.friend) : (await createBot(paths, { name: fixture.name, purpose: '' })).id
    rooms.set(id, room)
    let at = started
    for (const turn of fixture.turns) await appendBotTurn(paths, room, { ...turn, at: new Date(at += 4_000).toISOString() })
    if (fixture.state) await appendBotTurn(paths, room, { role: 'assistant', text: '', progress: true, work: [fixture.state], at: new Date(at += 1_000).toISOString() })
  }
  await launch()
  const open = async (id: string): Promise<Page> => {
    const page = await roomWindow(app, rooms.get(id)!)
    await page.locator('#boot').waitFor({ state: 'detached' })
    await page.getByTestId('bots-input').waitFor()
    return page
  }

  for (const [id, name] of [['weather-table', 'room-weather-table'], ['long-markdown', 'room-long-markdown'], ['code', 'room-code'], ['interim-captions', 'room-interim-captions'], ['empty', 'room-empty'], ['friend', 'room-friend']] as const) await shoot(await open(id), name)

  const flights = await open('flight-table'), lane = `bot-${rooms.get('flight-table')!}`, frame = pngFrame({ width: 1280, height: 800 })
  const address = `https://${fixtures.get('flight-table')!.frame}/osaka`
  await app.evaluate(({ BrowserWindow }, events) => { for (const win of BrowserWindow.getAllWindows()) for (const event of events) win.webContents.send('engram:event', event) }, [
    { type: 'bot:working', channel: lane, working: true },
    { type: 'bot:step', channel: lane, line: 'read_open_page: flights' },
    { type: 'agent:live', on: true, url: address, lane },
    { type: 'agent:frame', lane, url: address, data: frame.data, width: frame.width, height: frame.height },
    { type: 'bot:working', channel: lane, working: false },
  ])
  await flights.waitForTimeout(1500)
  await shoot(flights, 'room-flight-table')
  await size(flights, 1500, 900)
  await flights.getByTestId('work-panel-bigger').click()
  await flights.getByTestId('web-pane').waitFor()
  await shoot(flights, 'room-browser', BROWSER)
  await app.evaluate(({ BrowserWindow }, event) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', event) }, { type: 'agent:live', on: true, url: 'about:blank', lane })
  await flights.waitForTimeout(500)
  await shoot(flights, 'room-browser-blank', BROWSER)

  const typing = await open('typing')
  await typing.getByTestId('bots-input').fill(fixtures.get('typing')!.ask!)
  await typing.getByTestId('bots-input').press('Enter')
  await typing.getByTestId('bots-typing').waitFor()
  await shoot(typing, 'room-typing')

  const composer = await open('code')
  await composer.getByTestId('bots-input').fill('이 코드에서 확장자를 png로도 받게 바꾸고,\n같은 이름이 있으면 뒤에 번호를 붙여서 저장해줘.\n그리고 바꾸기 전 이름을 따로 적어 둘 수 있을까?')
  await shoot(composer, 'composer-multiline')
  await composer.getByTestId('bots-input-files').setInputFiles([
    { name: '거실 조명.png', mimeType: 'image/png', buffer: Buffer.from(pngFrame({ width: 320, height: 240 }).data, 'base64') },
    { name: '3월 견적서.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') },
  ])
  await composer.getByTestId('chat-file-card').nth(1).waitFor()
  await shoot(composer, 'composer-attachments')
}

async function mainShots(): Promise<void> {
  const { paths, userData, launch } = await scratch()
  const lead = (await loadBots(paths)).find(bot => bot.primary)!
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const say = async (room: string, minutes: number, turns: readonly Turn[]) => { let step = 0; for (const turn of turns) await appendBotTurn(paths, room, { ...turn, at: new Date(Date.parse(ago(minutes)) + 4_000 * step++).toISOString() }) }
  const answer = fixtures.get('long-markdown')!.turns
  await say(lead.id, 26, answer)
  const jimin = await createBot(paths, { name: '지민', purpose: '전시 소식 모으기' }), seoyeon = await createBot(paths, { name: '서연', purpose: '새 도구 살펴보기' }), doyun = await createBot(paths, { name: '도윤', purpose: '문서 만들기' })
  await say(jimin.id, 190, [{ role: 'user', text: '봄에 볼 만한 사진전 있으면 모아 줄래?' }, { role: 'assistant', text: '볼 만한 사진전은 네 곳이에요. 가까운 순으로 정리해 뒀어요.' }])
  await say(seoyeon.id, 12, [{ role: 'user', text: '이번 주 새로 나온 협업 도구 소식 있어?' }, { role: 'assistant', text: '두 곳이 새 기능을 냈어요. 표로 정리했어요.' }, { role: 'assistant', text: '한 곳은 가격도 바뀌었어요.' }])
  await say(doyun.id, 60 * 26, [{ role: 'assistant', text: '회의록 요약본 만들어 뒀어요.' }, { role: 'user', text: '워드 파일로도 하나 만들어 줘' }])
  const haneul = await friendRoom(paths, '하늘', '하람'), dam = await friendRoom(paths, '담이', '소담')
  const book = JSON.parse(await readFile(join(paths.cache, 'friends.json'), 'utf8')) as { friends: { id: string; owner: string; card?: unknown }[] }
  const haram = book.friends.find(friend => friend.owner === '하람')!
  haram.card = { bots: [{ id: '', name: '하늘', lead: true }, { id: 'bot-bada', name: '바다' }], scopes: ['work'] }
  await writeFile(join(paths.cache, 'friends.json'), JSON.stringify(book))
  await shareItem(paths, { title: '출시 일정표', text: '1월 둘째 주 출시, 셋째 주 회고', file: { name: '출시 일정.xlsx' }, to: 'all' }, new Date())
  await shareItem(paths, { title: '휴가 날짜', text: '12월 22일부터 26일까지 쉬어요.', to: [haram.id], ask: true }, new Date())
  await say(haneul, 48, [{ role: 'user', text: '하람 님 이번 주 배포 준비 어디까지 됐어?' }, { role: 'assistant', text: '검수까지 끝났고, 목요일에 올릴 예정이에요.' }])
  await say(`${haneul}-bot-bada`, 60 * 50, [{ role: 'assistant', text: '디자인 시안은 금요일에 공유한대요.' }])
  await say(dam, 60 * 24 * 9, [{ role: 'user', text: '소담 님 다음 주 휴가야?' }, { role: 'assistant', text: '네, 수요일부터 금요일까지 쉬어요.' }])
  await recordFacts(paths, PERSON_MEMORY, [{ text: '주말마다 텃밭을 가꿔요.', kind: 'profile' }, { text: '보고서는 표로 받는 걸 좋아해요.', kind: 'how' }, { text: '1월에 새 매장 오픈을 준비하고 있어요.', kind: 'project' }])
  await writeFile(join(userData, 'rooms-seen.json'), JSON.stringify({ since: ago(30), seen: {} }))
  await launch()
  const page = await listWindow(app)
  await page.locator('#boot').waitFor({ state: 'detached' })
  await page.getByTestId('main-room').getByTestId('bots-input').waitFor()
  await page.getByTestId('list-unread').first().waitFor()
  await shoot(page, 'main', MAIN)

  await page.getByTestId('list-search').fill('정리')
  await shoot(page, 'main-search', MAIN)
  await page.getByTestId('list-search').fill('')

  await page.getByTestId('list-plus').click()
  await shoot(page, 'main-plus-menu', MAIN)
  await page.getByTestId('list-add-friend').click()
  await page.getByTestId('friend-copy').waitFor()
  await shoot(page, 'main-add-friend-1', MAIN)
  await page.getByTestId('friend-copy').click()
  await page.getByTestId('friend-paste').fill('친구 추가 화면의 답장 받기에 이 메시지를 그대로 붙여 넣어 주세요.\nOP0C5mXq…')
  await shoot(page, 'main-add-friend-2', MAIN)
  await page.evaluate(() => { const real = window.setTimeout; window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) => ms === 1200 ? 0 : real(run, ms, ...rest)) as typeof window.setTimeout })
  await app.evaluate(({ BrowserWindow }, event) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', event) }, { type: 'room:changed', room: '', added: '하람' })
  await page.getByTestId('friend-done').waitFor()
  await shoot(page, 'main-add-friend-3', MAIN)
  await page.getByTestId('friend-done').click()

  await page.getByTestId('list-me').click()
  await shoot(page, 'main-profile-own', MAIN)
  await page.keyboard.press('Escape')
  await page.getByTestId(`list-row-${haneul}`).locator('.list-row-face').click()
  await shoot(page, 'main-profile-friend', MAIN)
  await page.keyboard.press('Escape')
  await page.getByTestId(`list-row-${jimin.id}`).locator('.list-row-face').click()
  await shoot(page, 'main-profile-bot', MAIN)
  await page.getByTestId('profile-sheet').getByTestId('bot-rename').click()
  await page.getByTestId('bot-name-field').fill('서연')
  await shoot(page, 'main-profile-rename-taken', MAIN)
  await page.getByTestId('bot-name-field').fill('지우')
  await shoot(page, 'main-profile-rename', MAIN)
  await page.getByTestId('bot-name-field').press('Escape')
  await page.keyboard.press('Escape')
  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-new-bot').click()
  await page.getByTestId('room-head').getByTestId('bot-name-field').waitFor()
  await shoot(page, 'main-new-bot', MAIN)
  await page.getByTestId('bot-name-field').fill('하루')
  await shoot(page, 'main-new-bot-typed', MAIN)
  await page.getByTestId('bot-name-field').press('Enter')
  await page.getByTestId('room-head').locator('.room-chip').getByText('하루').waitFor()
  await shoot(page, 'main-new-bot-named', MAIN)

  const card = await createTask(paths, '하늘', haneul)
  await updateTask(paths, card.id, task => { task.state = 'running'; task.approvals.push({ id: 'owner-1', words: '다음 주 휴가 언제부터예요?', host: '', url: ownerCard('하람', { item: '휴가 날짜' }), at: new Date().toISOString() }) })
  await everyWindow({ type: 'tasks:changed' })
  await page.getByTestId(`list-row-${haneul}`).click()
  await page.getByTestId('task-approval-owner-1').waitFor()
  await shoot(page, 'main-owner-card', MAIN)

  await shoot(page, 'main-narrow', LIST)
  const room = await roomWindow(app, seoyeon.id)
  await room.locator('#boot').waitFor({ state: 'detached' })
  await room.getByTestId('bots-input').waitFor()
  await shoot(room, 'room-detached', ROOM)
}

async function inviteShots(): Promise<void> {
  const { launch } = await scratch()
  await launch()
  const page = await listWindow(app)
  await page.locator('#boot').waitFor({ state: 'detached' })
  const answer = (channel: string, result: unknown) => app.evaluate(({ ipcMain }, [name, given]) => { ipcMain.removeHandler(name); ipcMain.handle(name, () => given) }, [channel, result] as const)
  const sheet = async (side: 'give' | 'take') => {
    await page.keyboard.press('Escape')
    await page.getByTestId('list-plus').click()
    await page.getByTestId('list-add-friend').click()
    await page.getByTestId(`friend-${side}`).click()
  }
  await sheet('give')
  await page.getByTestId('friend-until').waitFor()
  await shoot(page, 'invite-give-1')
  const made = await page.evaluate(() => window.engram.friendInvite())
  const code = 'code' in made ? made.code : null
  await page.getByTestId('friend-copy').click()
  await shoot(page, 'invite-give-copied')
  await answer('friends:invite', { ...made, expires: new Date(Date.now() + 1_500).toISOString() })
  await sheet('give')
  await page.getByTestId('friend-again').waitFor()
  await shoot(page, 'invite-give-expired')
  await sheet('take')
  await shoot(page, 'invite-take-empty')
  for (const [name, text] of [['own', `제 초대예요\n${code}`], ['damaged', `${code!.slice(0, 40)}`]] as const) {
    await page.getByTestId('friend-paste').fill(text)
    await page.getByTestId('friend-open').click()
    await page.locator(`[data-reason=${name}]`).waitFor()
    await shoot(page, `invite-refused-${name}`)
  }
  for (const reason of ['expired', 'used']) {
    await answer('friends:accept', { refused: reason })
    await page.getByTestId('friend-paste').fill(`친구가 보낸 초대예요\n${code}`)
    await page.getByTestId('friend-open').click()
    await page.locator(`[data-reason=${reason}]`).waitFor()
    await shoot(page, `invite-refused-${reason}`)
  }
  await answer('friends:accept', { ...made, expires: new Date(Date.now() + 1_500).toISOString() })
  await page.getByTestId('friend-open').click()
  await page.getByTestId('friend-paste').waitFor({ state: 'detached' })
  await page.getByTestId('friend-paste').waitFor()
  await shoot(page, 'invite-take-reply-expired')
  await answer('friends:accept', { ...made, expires: new Date(Date.now() + 30 * 60_000).toISOString() })
  await page.getByTestId('friend-paste').fill(`친구가 보낸 초대예요\n${code}`)
  await page.getByTestId('friend-open').click()
  await page.getByTestId('friend-paste').waitFor({ state: 'detached' })
  await shoot(page, 'invite-take-reply')
  await everyWindow({ type: 'room:changed', room: '', added: '하람' })
  await page.getByTestId('friend-done').waitFor()
  await shoot(page, 'invite-done')
}

async function avatarShots(): Promise<void> {
  const { paths, launch } = await scratch()
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const say = async (room: string, minutes: number, turns: readonly Turn[]) => { let step = 0; for (const turn of turns) await appendBotTurn(paths, room, { ...turn, at: new Date(Date.parse(ago(minutes)) + 4_000 * step++).toISOString() }) }
  const jimin = await createBot(paths, { name: '지민', purpose: '전시 소식 모으기' }), seoyeon = await createBot(paths, { name: '서연', purpose: '새 도구 살펴보기' }), doyun = await createBot(paths, { name: '도윤', purpose: '문서 만들기' })
  await say(jimin.id, 5, [{ role: 'user', text: '이걸로 프로필 사진 해줘' }, { role: 'assistant', text: '프로필 사진 바꿨어요.' }, { role: 'assistant', text: '다른 사진으로 바꾸고 싶으면 언제든 올려 주세요.' }])
  await say(seoyeon.id, 9, [{ role: 'user', text: '서연 프로필을 청록색 기본 그림으로 바꿔' }, { role: 'assistant', text: '서연 프로필을 청록색으로 바꿨어요.' }])
  await say(doyun.id, 14, [{ role: 'assistant', text: '회의록 요약본 만들어 뒀어요.' }])
  await updateBot(paths, seoyeon.id, { avatar: { tint: 3 } })
  const tints = ['주황', '노랑', '초록', '청록', '파랑', '보라', '연보라', '분홍']
  for (const [at, name] of tints.entries()) { const bot = await createBot(paths, { name }); await updateBot(paths, bot.id, { avatar: { tint: at } }); await say(bot.id, 600 + at, [{ role: 'assistant', text: `${name} 기본 그림이에요.` }]) }
  const haneul = await friendRoom(paths, '하늘', '하람')
  await say(haneul, 30, [{ role: 'user', text: '하람 님 이번 주 배포 준비 어디까지 됐어?' }, { role: 'assistant', text: '검수까지 끝났고, 목요일에 올릴 예정이에요.' }])
  await say(`${haneul}-bot-bada`, 40, [{ role: 'assistant', text: '디자인 시안은 금요일에 공유한대요.' }])
  await launch()
  const photo = (shift: number) => app.evaluate(({ nativeImage }, tone) => {
    const side = 256, data = Buffer.alloc(side * side * 4)
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const at = (y * side + x) * 4, upper = y < side * 0.55, sun = Math.hypot(x - 170, y - 90) < 34
      data[at] = sun ? 60 : upper ? 120 + tone : 60; data[at + 1] = sun ? 200 : upper ? 190 - y / 4 : 130 - y / 6 + (x % 40) / 4; data[at + 2] = sun ? 250 : upper ? 235 - y / 3 : 70; data[at + 3] = 255
    }
    return `data:image/jpeg;base64,${nativeImage.createFromBitmap(data, { width: side, height: side }).resize({ width: 128, height: 128 }).toJPEG(70).toString('base64')}`
  }, shift)
  const page = await listWindow(app)
  await page.locator('#boot').waitFor({ state: 'detached' })
  await page.evaluate(([id, image]) => window.engram.botUpdate(id!, { avatar: { image: image! } }), [jimin.id, await photo(0)])
  const book = JSON.parse(await readFile(join(paths.cache, 'friends.json'), 'utf8')) as { friends: { owner: string; card?: unknown }[] }
  book.friends.find(friend => friend.owner === '하람')!.card = { bots: [{ id: '', name: '하늘', lead: true, avatar: { image: await photo(110) } }, { id: 'bot-bada', name: '바다', avatar: { image: 'data:image/jpeg;base64,AAAA' } }], scopes: ['work'] }
  await writeFile(join(paths.cache, 'friends.json'), JSON.stringify(book))
  await everyWindow({ type: 'bots:changed' })
  await everyWindow({ type: 'room:changed', room: haneul })
  await page.getByTestId(`list-row-${jimin.id}`).click()
  await page.getByTestId('main-room').getByTestId('bots-input').waitFor()
  await page.waitForTimeout(500)
  await shoot(page, 'avatars-list-room', MAIN)
  await page.getByTestId(`list-row-${jimin.id}`).locator('.list-row-face').click()
  await shoot(page, 'avatars-profile-own', MAIN)
  await page.keyboard.press('Escape')
  await page.getByTestId(`list-row-${haneul}`).locator('.list-row-face').click()
  await shoot(page, 'avatars-profile-friend', MAIN)
  await page.keyboard.press('Escape')
  await page.getByTestId('main-room').getByTestId('bots-input').fill('이건 @')
  await page.getByTestId('mention-list').waitFor()
  await shoot(page, 'avatars-mention', MAIN)
  await page.getByTestId('main-room').getByTestId('bots-input').fill('')
  await page.getByTestId('list-window').locator('[data-testid="list-section-mine"]').evaluate(node => node.closest('[data-testid="list-window"]')!.querySelectorAll('*').forEach(one => { if (one.scrollHeight > one.clientHeight + 4) one.scrollTop = one.scrollHeight }))
  await shoot(page, 'avatars-presets-8', MAIN)
}

async function everyWindow(event: unknown): Promise<void> {
  await app.evaluate(({ BrowserWindow }, sent) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', sent) }, event)
}

async function engineStates(states: readonly unknown[]): Promise<void> {
  await app.evaluate(({ ipcMain, BrowserWindow }, given) => {
    ipcMain.removeHandler('engines:states'); ipcMain.handle('engines:states', () => given)
    for (const win of BrowserWindow.getAllWindows()) { win.webContents.send('engram:event', { type: 'engines:detected' }); win.webContents.send('engram:event', { type: 'engines:changed', engines: given }) }
  }, states)
}

async function flowShots(): Promise<void> {
  const fresh = await scratch()
  await writeFile(join(fresh.userData, 'settings.json'), JSON.stringify({ uiLanguage: 'ko', theme: 'light' }))
  app = await electron.launch({ args: [join(DESKTOP, 'out/main/index.js'), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: '', ENGRAM_USERDATA: fresh.userData, ENGRAM_ONBOARD_ROOT: join(fresh.userData, 'Openus'), ENGRAM_ENGINE: 'none', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1' } })
  const first = await listWindow(app)
  await first.getByTestId('onboarding').waitFor()
  await engineStates([{ id: 'claude', installed: true, loggedIn: true }])
  await first.getByTestId('onboard-brain-claude').waitFor()
  await shoot(first, 'onboarding-1', MAIN)
  await first.getByTestId('onboard-ai-next').click()
  await first.getByTestId('onboard-name').fill('윤재')
  await shoot(first, 'onboarding-2', MAIN)
  await app.close()

  const { paths, launch } = await scratch()
  const lead = (await loadBots(paths)).find(bot => bot.primary)!
  for (const [name, purpose] of [['지민', '전시 소식 모으기'], ['서연', '새 도구 살펴보기'], ['도윤', '문서 만들기']] as const) await createBot(paths, { name, purpose })
  const at = (seconds: number) => new Date(Date.now() - 20 * 60_000 + seconds * 1000).toISOString()
  await appendBotTurn(paths, lead.id, { role: 'user', text: '@지민 이번 주말에 갈 만한 전시 두 곳만 골라 줘', at: at(0) })
  await appendBotTurn(paths, lead.id, { role: 'assistant', text: '주말에 가기 좋은 전시 두 곳이에요. 둘 다 예약 없이 들어갈 수 있어요.', at: at(6) })
  const failing = await createBot(paths, { name: '하린', purpose: '가계부 정리' })
  await appendBotTurn(paths, failing.id, { role: 'user', text: '지난달 카드값을 항목별로 묶어 줘', at: at(0) })
  await appendBotTurn(paths, failing.id, { role: 'assistant', text: '', error: true, errorKind: 'outage', at: at(5) })
  const waiting = await friendRoom(paths, '하늘', '하람'), offline = await friendRoom(paths, '담이', '소담')
  const asked = fixtures.get('friend')!
  let tick = 0
  for (const turn of asked.turns) await appendBotTurn(paths, waiting, { ...turn, at: at(tick += 4) })
  await appendBotTurn(paths, waiting, { role: 'assistant', text: '', progress: true, work: [asked.state!], at: at(tick += 1) })
  await launch()
  const page = await listWindow(app)
  await page.locator('#boot').waitFor({ state: 'detached' })
  const input = page.getByTestId('main-room').getByTestId('bots-input')
  await input.waitFor()

  await everyWindow({ type: 'firstSetup:changed', status: { waiting: true, phase: 'filing', done: 18, total: 64, startedAt: Date.now() - 95_000 } })
  await page.getByTestId('first-setup').waitFor()
  await shoot(page, 'first-setup-bar', MAIN)
  await everyWindow({ type: 'firstSetup:changed', status: { waiting: false, phase: 'done', done: 64, total: 64, startedAt: 0 } })

  await page.getByTestId('bots-input-add').click()
  await page.getByTestId('composer-menu').waitFor()
  await shoot(page, 'composer-menu', MAIN)
  await page.keyboard.press('Escape')

  await input.fill('이 중에 가까운 곳은 @')
  await page.getByTestId('mention-list').waitFor()
  await shoot(page, 'mention-list', MAIN)
  await input.fill('')

  await page.evaluate(() => {
    const files = new DataTransfer()
    files.items.add(new File(['x'], '견적서.pdf', { type: 'application/pdf' }))
    document.querySelector('.bots-chat')!.dispatchEvent(new DragEvent('dragenter', { dataTransfer: files, bubbles: true }))
  })
  await page.getByTestId('room-drop').waitFor()
  await shoot(page, 'composer-drop', MAIN)
  await page.evaluate(() => {
    const files = new DataTransfer()
    files.items.add(new File(['x'], '견적서.pdf', { type: 'application/pdf' }))
    document.querySelector('.bots-chat')!.dispatchEvent(new DragEvent('dragleave', { dataTransfer: files, bubbles: true }))
  })
  await page.getByTestId('room-drop').waitFor({ state: 'detached' })

  await engineStates([{ id: 'claude', installed: true, loggedIn: false }])
  await page.getByTestId('chat-notice').waitFor()
  await shoot(page, 'room-signed-out', MAIN)
  await engineStates([{ id: 'claude', installed: true, loggedIn: true }])

  for (const [room, name] of [[failing.id, 'room-failed-resend'], [waiting, 'friend-room-waiting'], [offline, 'friend-room-offline']] as const) {
    await page.getByTestId(`list-row-${room}`).click()
    await page.getByTestId('main-room').locator(`[data-room="${room}"]`).waitFor()
    await shoot(page, name, MAIN)
  }

  await page.getByTestId('list-settings').click()
  await page.getByTestId('settings-view').waitFor()
  await shoot(page, 'settings', MAIN)
  await page.keyboard.press('Escape')

  await page.evaluate(() => window.engram.showQuickBot())
  const quick = app.windows().find(window => window.url().endsWith('#quick'))!
  await quick.getByTestId('quick-capture').waitFor()
  await quick.getByTestId('quick-input').fill('내일 오전 회의 자료 한 장으로 줄여 줘')
  await shoot(quick, 'quick-bar', [['', 0, 0]])
}

async function presenceAs(page: Page, on: (owner: string) => boolean): Promise<void> {
  const rows = await page.evaluate(() => window.engram.roomsList())
  for (const section of rows.people) if (section.owner !== undefined) { section.connected = on(section.owner); for (const row of section.rows) row.connected = section.connected }
  await app.evaluate(({ ipcMain, BrowserWindow }, given) => {
    ipcMain.removeHandler('rooms:list'); ipcMain.handle('rooms:list', () => given)
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'room:changed', room: '' })
  }, rows)
  await page.waitForTimeout(300)
}

async function presenceShots(): Promise<void> {
  const { paths, launch } = await scratch()
  await createBot(paths, { name: '지민', purpose: '전시 소식 모으기' })
  const haneul = await friendRoom(paths, '하늘', '하람'), dam = await friendRoom(paths, '담이', '소담')
  const seen = new Date(); seen.setHours(15, 20, 0, 0)
  const book = JSON.parse(await readFile(join(paths.cache, 'friends.json'), 'utf8')) as { friends: { owner: string; card?: unknown; seen?: string }[] }
  book.friends.find(friend => friend.owner === '하람')!.card = { bots: [{ id: '', name: '하늘', lead: true }, { id: 'bot-bada', name: '바다' }], scopes: ['work'] }
  const sodam = book.friends.find(friend => friend.owner === '소담')!
  sodam.seen = new Date(Math.min(seen.getTime(), Date.now() - 60_000)).toISOString()
  sodam.card = { bots: [{ id: '', name: '담이', lead: true }, { id: 'bot-bada', name: '바다' }], scopes: ['work'] }
  await writeFile(join(paths.cache, 'friends.json'), JSON.stringify(book))
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  await appendBotTurn(paths, haneul, { role: 'user', text: '하람 님 이번 주 배포 준비 어디까지 됐어?', at: at(48) })
  await appendBotTurn(paths, haneul, { role: 'assistant', text: '검수까지 끝났고, 목요일에 올릴 예정이에요.', at: at(47) })
  await appendBotTurn(paths, dam, { role: 'user', text: '소담 님 다음 주 휴가야?', at: at(200) })
  await appendBotTurn(paths, dam, { role: 'assistant', text: '네, 수요일부터 금요일까지 쉬어요.', at: at(199) })
  await launch()
  const page = await listWindow(app)
  await page.locator('#boot').waitFor({ state: 'detached' })
  const input = page.getByTestId('main-room').getByTestId('bots-input')
  await input.waitFor()

  await presenceAs(page, () => true)
  await shoot(page, 'list-friend-online', MAIN)
  await presenceAs(page, () => false)
  await shoot(page, 'list-friend-offline', MAIN)
  await presenceAs(page, owner => owner === '하람')

  await input.fill('@')
  await page.getByTestId('mention-list').waitFor()
  await shoot(page, 'mention-friends', MAIN)
  await input.fill('@담이 다음 주 일정 알려 줄 수 있어?')
  await page.getByTestId('mention-away').waitFor()
  await shoot(page, 'mention-offline-notice', MAIN)
  await input.fill('@바다')
  await page.getByTestId('mention-option').nth(0).dispatchEvent('mousedown')
  await page.getByTestId('mention-away').waitFor()
  await shoot(page, 'mention-shared-name', MAIN)
  await input.fill('')

  await page.getByTestId(`list-row-${haneul}`).click()
  await page.getByTestId('main-room').locator(`[data-room="${haneul}"]`).waitFor()
  await shoot(page, 'room-friend-online', MAIN)
  await page.getByTestId(`list-row-${dam}`).click()
  await page.getByTestId('friend-away').waitFor()
  await shoot(page, 'room-friend-offline', MAIN)
  await page.getByTestId(`list-row-${dam}`).locator('.list-row-face').click()
  await shoot(page, 'profile-friend-offline', MAIN)
  await page.keyboard.press('Escape')
}

async function queueShots(): Promise<void> {
  const { paths, launch } = await scratch()
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const state = (work: string, minutes: number, turn = 'q1') => ({ role: 'assistant' as const, text: '', progress: true, work: [work], at: at(minutes), turn })
  const rooms: [string, string, string, (room: string) => Promise<void>][] = [
    ['room-queued', '누리', '보람', async room => { await appendBotTurn(paths, room, { role: 'user', text: '금요일 저녁 비어 있어?', at: at(3), turn: 'q1' }); await appendBotTurn(paths, room, state('queued', 3)) }],
    ['room-queued-two', '가람', '은솔', async room => { await appendBotTurn(paths, room, { role: 'user', text: '지난번 빌려준 책 다 읽었어?', at: at(30), turn: 'q1' }); await appendBotTurn(paths, room, state('queued', 30)); await appendBotTurn(paths, room, { role: 'user', text: '다 읽었으면 금요일에 받으러 갈게', at: at(2), turn: 'q2' }); await appendBotTurn(paths, room, state('queued', 2, 'q2')) }],
    ['room-delivered-waiting-owner', '새봄', '다온', async room => { await appendBotTurn(paths, room, { role: 'user', text: '이번 달 회식 장소 정해졌어?', at: at(90), turn: 'q1' }); await appendBotTurn(paths, room, state('queued', 90)); await appendBotTurn(paths, room, state('sent', 1)); await appendBotTurn(paths, room, state('waiting', 1)) }],
    ['room-answered-later', '여름', '하진', async room => { await appendBotTurn(paths, room, { role: 'user', text: '주말 등산 몇 시에 모여?', at: at(240), turn: 'q1' }); await appendBotTurn(paths, room, state('queued', 240)); await appendBotTurn(paths, room, state('sent', 2)); await appendBotTurn(paths, room, { role: 'assistant', text: '토요일 아침 7시에 정류장에서 모여요.', turn: 'q1', by: { id: room, name: '여름' }, at: at(1) }) }],
    ['room-not-delivered', '이슬', '서진', async room => { await appendBotTurn(paths, room, { role: 'user', text: '그때 말한 사진 보내 줄 수 있어?', at: at(7 * 24 * 60 + 5), turn: 'q1' }); await appendBotTurn(paths, room, state('queued', 7 * 24 * 60 + 5)); await appendBotTurn(paths, room, state('not_delivered', 1)) }],
  ]
  const made: [string, string][] = []
  for (const [shot, bot, owner, fill] of rooms) { const room = await friendRoom(paths, bot, owner); await fill(room); made.push([shot, room]) }
  await launch()
  const page = await listWindow(app)
  await page.locator('#boot').waitFor({ state: 'detached' })
  await page.getByTestId('main-room').getByTestId('bots-input').waitFor()
  await presenceAs(page, owner => ['다온', '하진'].includes(owner))
  for (const [shot, room] of made) {
    await page.getByTestId(`list-row-${room}`).click()
    await page.getByTestId('main-room').locator(`[data-room="${room}"]`).waitFor()
    await shoot(page, shot, MAIN)
  }
}

try {
  if (only === 'queue') await queueShots()
  if (only === 'presence') await presenceShots()
  if (!only || only === 'rooms') await roomShots()
  if (!only) await app!.close()
  if (!only || only === 'main') await mainShots()
  if (!only) await app!.close()
  if (!only || only === 'flows') await flowShots()
  if (!only) await app!.close()
  if (!only || only === 'invite') await inviteShots()
  if (!only) await app!.close()
  if (!only || only === 'avatars') await avatarShots()
} finally {
  await app!.close()
}
console.log(out)
