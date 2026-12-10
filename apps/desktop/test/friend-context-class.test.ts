import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { appendBotTurn, changeFriends, createBot, gatedItem, identity, initVault, isOpen, keepFriend, loadBots, pairedHub, pairedTransport, PERSON_MEMORY, readBotTranscript, readExchanges, readFriends, readInbox, readOutbox, recordFacts, shareItem, unshareItem, TEAM_MEMORY, type Engine, type Friend, type FriendSecrets, type ToolSessionJob, type VaultPaths } from 'core'
import { memorySecrets } from '../src/main/connectors.js'
import { friendDesk, roomOf, type Desk, type OwnerSaid } from '../src/main/friends.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { stateTurn } from '../src/shared/rooms.js'
fakeClockEach()

const open: Desk[] = []
afterEach(async () => { vi.useRealTimers(); await Promise.all(open.splice(0).map(desk => desk.close())) })

const SEEN = { open: '느티나무 상판 두께는 사십 밀리', all: '공방 쉬는 날은 매달 첫째 화요일', work: '등받이 곡선 다듬기 끝', gatedTitle: '자작 합판 매입가' }
const NEVER = {
  person: '열쇠는 현관 우산꽂이 바닥', mate: '보조 팀원이 기억하는 거래처 계좌', teamOff: '등받이 곡선 다듬기 끝', other: '끌 쪽에만 알려준 원목 산지',
  otherGated: '끌 전용 확인 항목', otherGatedText: '끌만 들을 수 있는 대금 조건', nobody: '아무에게도 안 준 메모 조각', gated: '자작 합판 한 장 칠만 이천 원',
  room: '주인이 봇과 나눈 공구 정리 이야기', matePurpose: '보조가 맡은 비공개 장부 정리', otherRoom: '보람이 물어본 식탁 다리 이야기', file: '납품확인서-원본', secret: 'hinoki-secret-4417',
}

type Script = (job: ToolSessionJob, heard: string[]) => Promise<string>
const engineOf = (script: Script, jobs: ToolSessionJob[], heard: string[]): Engine => ({ id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: await script(job, heard) } } }) as unknown as Engine

async function side(hub: ReturnType<typeof pairedHub>, address: string, bot: string, person: string, script: Script, owner: (signal: AbortSignal) => Promise<OwnerSaid>, secrets: FriendSecrets = memorySecrets()) {
  const root = await realpath(await mkdtemp(resolve('tmp/friend-context-')))
  const paths = await initVault(join(root, 'vault'), { git: false })
  await createBot(paths, { name: bot })
  const jobs: ToolSessionJob[] = [], heard: string[] = [], cards: string[] = [], standing = new Set<string>()
  const desk = friendDesk({ paths, secrets, person, loopback: true, transport: allowed => pairedTransport(hub, address, allowed),
    standing: { covers: async (friend, item) => standing.has(`${friend} ${item ?? ''}`), keep: async (friend, item) => { standing.add(`${friend} ${item ?? ''}`) }, forget: async friend => { for (const one of [...standing]) if (one.startsWith(`${friend} `)) standing.delete(one) } },
    answer: { engine: async () => ({ engine: engineOf(script, jobs, heard), guided: false }), owner: async (_room, _friend, card, signal) => { cards.push(`${card.asked} | ${card.says} | ${card.item ?? ''}`); return owner(signal) } } })
  open.push(desk)
  return { paths, desk, secrets, jobs, heard, cards, standing }
}

const keyOf = async () => {
  const made = await identity(memorySecrets(), true)
  if (!made || made === 'no_secure_storage') throw new Error('no key')
  return made.key
}

async function seed(paths: VaultPaths, secrets: FriendSecrets, asker: Friend) {
  const third = await keepFriend(paths, { key: await keyOf(), bot: '끌', owner: '보람' }, 'active') as Friend
  const mate = await createBot(paths, { name: '보조', purpose: NEVER.matePurpose })
  const primary = (await loadBots(paths)).find(one => one.primary)!
  await recordFacts(paths, PERSON_MEMORY, [NEVER.person])
  await recordFacts(paths, mate.id, [NEVER.mate])
  await recordFacts(paths, TEAM_MEMORY, [{ text: SEEN.work, kind: 'done' }])
  await shareItem(paths, { title: '상판 두께', text: SEEN.open, to: [asker.id] }, new Date())
  await shareItem(paths, { title: '쉬는 날', text: SEEN.all, to: 'all' }, new Date())
  await shareItem(paths, { title: '원목 산지', text: NEVER.other, to: [third.id] }, new Date())
  await shareItem(paths, { title: NEVER.otherGated, text: NEVER.otherGatedText, to: [third.id], ask: true }, new Date())
  await shareItem(paths, { title: '빈 메모', text: NEVER.nobody, to: ['friend-that-left'] }, new Date())
  await shareItem(paths, { title: SEEN.gatedTitle, text: NEVER.gated, to: [asker.id], ask: true }, new Date())
  await appendBotTurn(paths, primary.id, { role: 'user', text: NEVER.room, at: new Date().toISOString() })
  await appendBotTurn(paths, roomOf(third), { role: 'assistant', text: NEVER.otherRoom, at: new Date().toISOString(), by: { id: roomOf(third), name: '끌' } })
  await mkdir(paths.inbox, { recursive: true })
  await writeFile(join(paths.inbox, `${NEVER.file}.txt`), `${NEVER.file} 서명본`)
  await secrets.set('friend-extra', NEVER.secret)
  await writeFile(join(paths.privateDir, 'note.txt'), NEVER.secret).catch(async () => { await mkdir(paths.privateDir, { recursive: true }); await writeFile(join(paths.privateDir, 'note.txt'), NEVER.secret) })
}

const walk = async (dir: string): Promise<string[]> => (await readdir(dir, { withFileTypes: true }).catch(() => [])).flatMap(entry => entry.isDirectory() ? [] : [join(dir, entry.name)]).concat(...await Promise.all((await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => walk(join(dir, entry.name)))))
const STRUCTURE = /^workspace\/(\.gitignore|AGENTS\.md|\.engram\/(agents-written|bots\.pre-step8\.json|friends\.json))$/

async function workshop(script: Script, owner: (signal: AbortSignal) => Promise<OwnerSaid>) {
  const hub = pairedHub()
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담', async () => '네.', async () => 'cancel')
  const nuri = await side(hub, '127.0.0.2', '대패', '누리', script, owner)
  const { link } = await sodam.desk.invite() as { link: string }
  const { reply } = await nuri.desk.accept(link) as { reply: string }
  await sodam.desk.accept(reply)
  await new Promise(done => setTimeout(done, 20))
  const asker = (await readFriends(nuri.paths)).friends[0]!
  await seed(nuri.paths, nuri.secrets, asker)
  const [row] = await sodam.desk.rooms()
  return { sodam, nuri, asker, room: row!.room }
}

const ask = async (from: { desk: Desk; paths: VaultPaths }, room: string, text: string) => {
  await from.desk.send(room, text)
  return vi.waitFor(async () => {
    expect((await readOutbox(from.paths)).filter(one => one.thread === room).some(isOpen)).toBe(false)
    const last = (await readBotTranscript(from.paths, room)).at(-1)
    const state = last && stateTurn(last) || 'answered'
    expect(state).not.toBe('waiting')
    return state
  })
}

const request = (job: ToolSessionJob, heard: string[]) => [job.system, job.opening ?? '', job.prompt, ...job.tools.map(one => `${one.name}${one.description}${JSON.stringify(one.argsSchema)}`), ...heard].join('\n')
const callGated: Script = async (job, heard) => {
  heard.push(await job.tools[0]!.run({ question: '합판 값을 알려줘도 될까요?', item: SEEN.gatedTitle }, { task: '' }) as string)
  return '확인해 볼게요.'
}

it('every store in the vault holds a canary, and the answer step\'s whole request, tool results included, holds only what this friend may see, with sharing on or off', async () => {
  const { sodam, nuri, asker, room } = await workshop(callGated, async () => 'cancel')
  const unmarked = []
  for (const file of await walk(nuri.paths.root)) {
    const text = await readFile(file, 'utf8').catch(() => '')
    const shown = relative(nuri.paths.root, file).split(sep).join('/')
    if (![...Object.values(NEVER), ...Object.values(SEEN)].some(canary => text.includes(canary)) && !STRUCTURE.test(shown)) unmarked.push(shown)
  }
  expect(unmarked).toEqual([])
  for (const scopes of [['work'], []]) {
    await changeFriends(nuri.paths, friends => { for (const one of friends) if (one.id === asker.id) one.scopes = scopes })
    nuri.jobs.length = 0; nuri.heard.length = 0
    expect(await ask(sodam, room, '요즘 공방 어때요?')).toBe('declined')
    const [job] = nuri.jobs, seen = request(job!, nuri.heard)
    expect(job!.tools.map(one => one.name)).toEqual(['ask_owner'])
    for (const [name, canary] of Object.entries(NEVER)) if (name !== 'teamOff' || !scopes.length) expect(seen, `${scopes} ${name}`).not.toContain(canary)
    for (const shown of [SEEN.open, SEEN.all, SEEN.gatedTitle, ...scopes.length ? [SEEN.work] : []]) expect(seen, `${scopes} ${shown}`).toContain(shown)
  }
  expect((await readExchanges(nuri.paths)).at(-1)).toMatchObject({ used: ['상판 두께', '쉬는 날'], gated: { title: SEEN.gatedTitle, agreed: false } })
})

it('an ask-first item\'s text reaches the answer step only as the result of an approval; declined, unanswered, blocked or removed while waiting, it never does', async () => {
  const held = (signal: AbortSignal) => new Promise<OwnerSaid>(done => signal.addEventListener('abort', () => done('cancel')))
  for (const [owner, state, after] of [
    [async () => 'cancel' as const, 'declined', undefined],
    [async () => 'later' as const, 'no_answer', undefined],
    [held, 'blocked', 'block'],
    [held, 'removed', 'remove'],
  ] as const) {
    const { sodam, nuri, asker, room } = await workshop(callGated, owner)
    const asked = ask(sodam, room, '합판 얼마에 사셨어요?')
    if (after) { await vi.waitFor(() => expect(nuri.cards).toHaveLength(1)); await nuri.desk[after](asker) }
    expect(await asked).toBe(state)
    expect(request(nuri.jobs[0]!, nuri.heard), state).not.toContain(NEVER.gated)
    expect(JSON.stringify(await readBotTranscript(sodam.paths, room))).not.toContain(NEVER.gated)
  }
  const { sodam, nuri, room } = await workshop(async (job, heard) => {
    heard.push(await job.tools[0]!.run({ question: '다른 거', item: NEVER.otherGated }, { task: '' }) as string)
    heard.push(await job.tools[0]!.run({ question: '합판 값을 알려줘도 될까요?', item: SEEN.gatedTitle }, { task: '' }) as string)
    return heard.at(-1)!.includes(NEVER.gated) ? `합판은 ${NEVER.gated}이에요.` : '못 알려 드려요.'
  }, async () => 'always')
  expect(await ask(sodam, room, '합판 얼마에 사셨어요?')).toBe('answered')
  expect(nuri.cards).toEqual([`합판 얼마에 사셨어요? | 합판 값을 알려줘도 될까요? | ${SEEN.gatedTitle}`])
  expect(`${nuri.jobs[0]!.system}${nuri.jobs[0]!.prompt}`).not.toContain(NEVER.gated)
  expect(JSON.parse(nuri.heard[0]!)).toEqual({ refused: 'No ask-first item has that title.', askFirst: [SEEN.gatedTitle] })
  expect(nuri.heard[1]).toContain(NEVER.gated)
  expect(await ask(sodam, room, '다시 한 번만 알려줘요')).toBe('answered')
  expect(nuri.cards).toHaveLength(1)
  expect(JSON.parse(nuri.heard[3]!)).toEqual({ agreed: true, text: NEVER.gated })
})

it('an ask-first item changed while its owner card is open never reaches the answer step, whatever the owner presses', async () => {
  const later = '자작 합판 값은 다음 주에 다시 정해요'
  const changes: [string, (paths: VaultPaths, asker: Friend) => Promise<unknown>][] = [
    ['replaced', paths => shareItem(paths, { title: SEEN.gatedTitle, text: later, to: 'all', ask: true }, new Date())],
    ['unshared', paths => unshareItem(paths, SEEN.gatedTitle, undefined)],
    ['narrowed', (paths, asker) => unshareItem(paths, SEEN.gatedTitle, { drop: [asker.id], everyone: [] })],
  ]
  for (const [how, change] of changes) for (const pressed of ['approve', 'always'] as const) {
    let release: (said: OwnerSaid) => void = () => undefined
    const { sodam, nuri, asker, room } = await workshop(callGated, () => new Promise<OwnerSaid>(done => { release = done }))
    const asked = ask(sodam, room, '판재 사 온 값이 궁금해요')
    await vi.waitFor(() => expect(nuri.cards).toHaveLength(1))
    await change(nuri.paths, asker)
    release(pressed)
    await asked
    expect(JSON.parse(nuri.heard[0]!), `${how} ${pressed}`).toMatchObject({ refused: 'That ask-first item changed while the owner was asked.' })
    expect(request(nuri.jobs[0]!, nuri.heard), `${how} ${pressed}`).not.toContain(NEVER.gated)
    expect(request(nuri.jobs[0]!, nuri.heard), `${how} ${pressed}`).not.toContain(later)
    expect(nuri.standing.size, `${how} ${pressed}`).toBe(0)
    expect((await readExchanges(nuri.paths)).at(-1), `${how} ${pressed}`).toMatchObject({ gated: { title: SEEN.gatedTitle, agreed: false } })
  }
})

it('a friend blocked, removed or shown none of the person\'s bots while an ask-first item waits on a standing rule or the owner\'s press never gets its text, even before the step is stopped', async () => {
  const losses: Record<string, (one: Friend) => void> = { blocked: one => { one.status = 'blocked' }, removed: one => { one.status = 'removed' }, hidden: one => { one.shows = [] } }
  for (const status of Object.keys(losses)) for (const path of ['standing', 'owner'] as const) {
    const shelf: { paths?: VaultPaths } = {}
    const drop = () => changeFriends(shelf.paths!, friends => { for (const one of friends) losses[status]!(one) })
    const { sodam, nuri, asker, room } = await workshop(async (job, heard) => {
      if (path === 'standing') await drop()
      heard.push(await job.tools[0]!.run({ question: '판재 값 알려 드려도 될까요?', item: SEEN.gatedTitle }, { task: '' }) as string)
      return heard.at(-1)!.includes(NEVER.gated) ? `합판은 ${NEVER.gated}이에요.` : '못 알려 드려요.'
    }, async () => { await drop(); return 'always' })
    shelf.paths = nuri.paths
    if (path === 'standing') nuri.standing.add(`${asker.id} ${(await gatedItem(nuri.paths, asker.id, SEEN.gatedTitle))!.id}`)
    await sodam.desk.send(room, '판재 사 온 값이 궁금해요')
    const ended = await vi.waitFor(async () => { const [one] = await readInbox(nuri.paths); expect(one?.state ?? 'received').not.toBe('received'); return one! })
    expect(ended.state, `${status} ${path}`).toBe('refused')
    expect(request(nuri.jobs[0]!, nuri.heard), `${status} ${path}`).not.toContain(NEVER.gated)
    expect(JSON.stringify(await readBotTranscript(sodam.paths, room)), `${status} ${path}`).not.toContain(NEVER.gated)
    expect(nuri.cards, `${status} ${path}`).toHaveLength(path === 'owner' ? 1 : 0)
  }
})
