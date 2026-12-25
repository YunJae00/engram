import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { appendBotTurn, moveBotTurnLast, readBotTranscript, readBotTurnsWithUnanswered } from '../src/bots.js'
import { claimNext, enqueue, finish, INBOX_PRIORITY, INBOX_KEEP_CLOSED_DAYS, INBOX_MAX_ATTEMPTS, INBOX_OPEN_MAX, inboxFile, inboxTurnKey, openForRoot, openItems, park, pass, recoverInbox, owedItemId, requeueClaimed, resumeItem, wordsToRead, type InboxItem, type InboxKind, type InboxRecords } from '../src/bot-inbox.js'
import type { DelegatedTask } from '../src/delegated-tasks.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const SEATS = ['b0', 'b1', 'b2', 'b3', 'b4', 'user', 'bot_reply', 'bot', 'scheduled']
const desk = async () => {
  const paths = await initVault(await tmpVaultRoot('bot-inbox'), { git: false })
  await mkdir(paths.cache, { recursive: true })
  await writeFile(join(paths.cache, 'bots.json'), JSON.stringify({ bots: SEATS.map(id => ({ id, name: id, purpose: '', createdAt: day(0).toISOString() })) }))
  return paths
}
const asked = (part: string) => ({ root: 'j-asked', job: 'j-asked', part, hop: 1, path: ['b0'] })
const day = (n: number): Date => new Date(Date.UTC(2026, 11, 1 + n, 3))
const stored = async (paths: Awaited<ReturnType<typeof desk>>, botId: string) => JSON.parse(await readFile(inboxFile(paths, botId), 'utf8')) as { items: InboxItem[]; unreadable?: unknown[] }
const added = async (paths: Awaited<ReturnType<typeof desk>>, item: Parameters<typeof enqueue>[1], now?: Date): Promise<InboxItem> => {
  const result = await enqueue(paths, item.kind === 'bot' && !item.thread ? { ...item, thread: asked(item.id ?? item.text) } : item, now)
  if (!result.ok) throw new Error(result.reason)
  return result.item
}
const noRecords: InboxRecords = { turns: [], tasks: [], lostFiles: new Set(), owed: () => false }

test('a claimed item goes back to the queue after a restart and fails at the attempts cap', async () => {
  const paths = await desk()
  const item = await added(paths, { botId: 'b1', kind: 'scheduled', text: '화분 물 주기 알림' })
  for (let attempt = 1; attempt <= INBOX_MAX_ATTEMPTS; attempt++) {
    expect((await claimNext(paths, 'b1'))?.attempts).toBe(attempt)
    const moved = await requeueClaimed(paths)
    expect(moved.map(one => [one.id, one.state])).toEqual([[item.id, attempt < INBOX_MAX_ATTEMPTS ? 'queued' : 'failed']])
  }
  expect(await claimNext(paths, 'b1')).toBeUndefined()
  expect(await openItems(paths, 'b1')).toEqual([])
})

test('a parked item waits with its task and comes back with its kind and age', async () => {
  const paths = await desk()
  const first = await added(paths, { botId: 'b1', kind: 'user', text: '창고 재고 엑셀 보내도 돼?' }, day(0))
  await claimNext(paths, 'b1')
  await park(paths, 'b1', first.id, 't-7')
  expect((await openItems(paths, 'b1'))[0]).toMatchObject({ state: 'waiting', attempts: 0, taskId: 't-7' })
  await added(paths, { botId: 'b1', kind: 'user', text: '나중에 온 말' }, day(1))
  expect(await claimNext(paths, 'b1')).toMatchObject({ text: '나중에 온 말' })
  await resumeItem(paths, 'b1', first.id)
  expect((await openItems(paths, 'b1')).find(one => one.id === first.id)).toMatchObject({ state: 'queued', createdAt: first.createdAt, kind: 'user', taskId: 't-7' })
})

test('the same words sent to two bots at the same moment get two different ids, so one bot\'s item never names another bot\'s work', async () => {
  const paths = await desk()
  const one = await added(paths, { botId: 'b1', kind: 'user', text: '장바구니 같이 봐줘', room: 'b0' }, day(2))
  const two = await added(paths, { botId: 'b2', kind: 'user', text: '장바구니 같이 봐줘', room: 'b0' }, day(2))
  expect(one.id).not.toBe(two.id)
})

test('two callers enqueueing at once both keep their item', async () => {
  const paths = await desk()
  await Promise.all(Array.from({ length: 12 }, (_, n) => enqueue(paths, { botId: 'b1', kind: n % 2 ? 'user' : 'scheduled', text: `동시에 ${n}` })))
  expect((await openItems(paths, 'b1')).map(one => one.text).sort()).toEqual(Array.from({ length: 12 }, (_, n) => `동시에 ${n}`).sort())
  expect(new Set((await openItems(paths, 'b1')).map(one => one.id)).size).toBe(12)
})

test('an id that is still open is not added twice, and a closed one is queued again', async () => {
  const paths = await desk()
  const id = owedItemId('t-3')
  await added(paths, { id, botId: 'b1', kind: 'bot_reply', text: '' })
  await added(paths, { id, botId: 'b1', kind: 'bot_reply', text: '' })
  expect(await openItems(paths, 'b1')).toHaveLength(1)
  await claimNext(paths, 'b1')
  await finish(paths, 'b1', id, 'done')
  await added(paths, { id, botId: 'b1', kind: 'bot_reply', text: '' })
  expect((await stored(paths, 'b1')).items.map(one => one.state)).toEqual(['queued'])
})

test('a write that throws leaves the old file whole', async () => {
  const paths = await desk()
  await added(paths, { botId: 'b1', kind: 'user', text: '먼저 온 말' })
  const before = await readFile(inboxFile(paths, 'b1'), 'utf8')
  await mkdir(`${inboxFile(paths, 'b1')}.${process.pid}.tmp`)
  await expect(enqueue(paths, { botId: 'b1', kind: 'user', text: '못 쓰는 말' })).rejects.toThrow()
  expect(await readFile(inboxFile(paths, 'b1'), 'utf8')).toBe(before)
})

test('a file that does not parse is never written over', async () => {
  const paths = await desk()
  await mkdir(dirname(inboxFile(paths, 'b1')), { recursive: true })
  await writeFile(inboxFile(paths, 'b1'), '{"items": [ {"id": ')
  await expect(enqueue(paths, { botId: 'b1', kind: 'user', text: '새 말' })).rejects.toThrow(/could not be read/)
  await expect(claimNext(paths, 'b1')).rejects.toThrow(/could not be read/)
  expect(await readFile(inboxFile(paths, 'b1'), 'utf8')).toBe('{"items": [ {"id": ')
  expect(await openItems(paths, 'b1')).toEqual([])
})

test('a bad item among good ones survives three rewrites', async () => {
  const paths = await desk()
  const good = await added(paths, { botId: 'b1', kind: 'user', text: '멀쩡한 말' })
  const bad = { id: 7, note: '읽을 수 없는 항목' }
  await writeFile(inboxFile(paths, 'b1'), JSON.stringify({ items: [good, bad] }))
  for (const text of ['하나', '둘', '셋']) await added(paths, { botId: 'b1', kind: 'scheduled', text })
  const file = await stored(paths, 'b1')
  expect(file.unreadable).toEqual([bad])
  expect(file.items.map(one => one.text)).toEqual(['멀쩡한 말', '하나', '둘', '셋'])
})

test('a full inbox refuses a schedule and never the person', async () => {
  const paths = await desk()
  for (let n = 0; n < INBOX_OPEN_MAX; n++) await added(paths, { botId: 'b1', kind: 'scheduled', text: `예약 ${n}` })
  expect(await enqueue(paths, { botId: 'b1', kind: 'scheduled', text: '쉰한 번째' })).toEqual({ ok: false, reason: 'inbox-full' })
  expect((await enqueue(paths, { botId: 'b1', kind: 'user', text: '그래도 받는 말' })).ok).toBe(true)
  expect(await openItems(paths, 'b1')).toHaveLength(INBOX_OPEN_MAX + 1)
})

test('a full inbox still takes every reply its bot is owed', async () => {
  const paths = await desk()
  for (let n = 0; n < INBOX_OPEN_MAX; n++) await added(paths, { botId: 'b1', kind: 'scheduled', text: `예약 ${n}` })
  const home = await enqueue(paths, { id: 'r-job-part', botId: 'b1', kind: 'bot_reply', text: '', replyTo: { botId: 'b1', job: 'job', part: 'part' }, reply: { state: 'done' } })
  const owed = await enqueue(paths, { id: 'o-task', botId: 'b1', kind: 'bot_reply', text: '' })
  expect([home.ok, owed.ok]).toEqual([true, true])
  expect((await openItems(paths, 'b1')).filter(one => one.kind === 'bot_reply').map(one => one.id)).toEqual(['r-job-part', 'o-task'])
})

test('pruning keeps open items and closed ones younger than the keep window', async () => {
  const paths = await desk()
  const old = await added(paths, { botId: 'b1', kind: 'user', text: '오래전에 끝난 말' }, day(0))
  const open = await added(paths, { botId: 'b1', kind: 'scheduled', text: '오래 기다리는 예약' }, day(0))
  await claimNext(paths, 'b1', day(0))
  await finish(paths, 'b1', old.id, 'done', undefined, day(0))
  const recent = await added(paths, { botId: 'b1', kind: 'user', text: '어제 끝난 말' }, day(INBOX_KEEP_CLOSED_DAYS))
  await claimNext(paths, 'b1', day(INBOX_KEEP_CLOSED_DAYS))
  await finish(paths, 'b1', recent.id, 'done', undefined, day(INBOX_KEEP_CLOSED_DAYS))
  await added(paths, { botId: 'b1', kind: 'user', text: '오늘 온 말' }, day(INBOX_KEEP_CLOSED_DAYS + 1))
  expect((await stored(paths, 'b1')).items.map(one => one.text)).toEqual([open.text, recent.text, '오늘 온 말'])
})

test('finishing a message of the person takes the inbox mark off its stored turn', async () => {
  const paths = await desk()
  const item = await added(paths, { botId: 'b1', kind: 'user', text: '회의실 예약 확인해 줘' })
  await appendBotTurn(paths, 'b1', { role: 'user', text: item.text, at: item.createdAt, inbox: item.id, key: inboxTurnKey(item.id) })
  await claimNext(paths, 'b1')
  await finish(paths, 'b1', item.id, 'done', 't-2')
  const [turn] = await readBotTranscript(paths, 'b1')
  expect(turn).toMatchObject({ text: item.text, key: inboxTurnKey(item.id) })
  expect(turn?.inbox).toBeUndefined()
  expect((await stored(paths, 'b1')).items[0]).toMatchObject({ state: 'done', taskId: 't-2' })
})

test('finishing or passing an item names the bots it was holding', async () => {
  const paths = await desk()
  const first = await added(paths, { botId: 'b1', kind: 'user', text: '첫 사람', turn: 'm1' })
  const second = await added(paths, { botId: 'b2', kind: 'user', text: '둘째 사람', turn: 'm1', after: { botId: 'b1', id: first.id } })
  expect(await claimNext(paths, 'b2')).toBeUndefined()
  expect(await pass(paths, 'b1', first.id)).toEqual(['b2'])
  expect(await pass(paths, 'b1', first.id)).toEqual([])
  expect((await claimNext(paths, 'b2'))?.id).toBe(second.id)
  const third = await added(paths, { botId: 'b3', kind: 'user', text: '셋째 사람', turn: 'm1', after: { botId: 'b2', id: second.id } })
  expect(await claimNext(paths, 'b3')).toBeUndefined()
  expect(await finish(paths, 'b2', second.id, 'done')).toEqual(['b3'])
  expect((await claimNext(paths, 'b3'))?.id).toBe(third.id)
})

test('open items of one root are found together', async () => {
  const thread = (root: string) => ({ root, job: root, part: 'm1', hop: 1, path: ['b0'] })
  const items = [
    { id: 'a', botId: 'b1', kind: 'bot', state: 'queued', text: '', createdAt: '', attempts: 0, thread: thread('t-1') },
    { id: 'b', botId: 'b1', kind: 'bot', state: 'done', text: '', createdAt: '', attempts: 0, thread: thread('t-1') },
    { id: 'c', botId: 'b1', kind: 'bot', state: 'claimed', text: '', createdAt: '', attempts: 0, thread: thread('t-2') },
  ] as InboxItem[]
  expect(openForRoot(items, 't-1').map(one => one.id)).toEqual(['a'])
})

const garbage = Buffer.from([0x7b, 0x22, 0x69, 0x74, 0xff, 0xfe, 0x00, 0x13, 0x37])
const owedTask = (id: string, botId: string, extra: Partial<DelegatedTask> = {}): DelegatedTask => ({ id, goal: '분기 보고서 초안', botId, state: 'waiting', turns: 1, createdAt: day(0).toISOString(), updatedAt: day(0).toISOString(), approvals: [], log: [], ...extra })

test('garbage bytes are kept aside and the queued message and the owed result come back', async () => {
  const paths = await desk()
  const said = await added(paths, { botId: 'b1', kind: 'user', text: '점심 메뉴 후보 골라줘', request: { attachments: ['f-1'] } })
  const due = await added(paths, { botId: 'b1', kind: 'scheduled', text: '아침 브리핑' })
  await appendBotTurn(paths, 'b1', { role: 'user', text: said.text, at: said.createdAt, attachments: ['f-1'], inbox: said.id, key: inboxTurnKey(said.id) })
  await writeFile(inboxFile(paths, 'b1'), garbage)
  const records: InboxRecords = { turns: await readBotTranscript(paths, 'b1'), tasks: [owedTask('t-5', 'b1'), owedTask('t-6', 'b2')], lostFiles: new Set(), owed: () => true }
  const out = await recoverInbox(paths, 'b1', async () => records)
  expect((await readFile(out.quarantined)).equals(garbage)).toBe(true)
  expect(out.quarantined).toMatch(/b1\.json\.corrupt-[0-9a-f]{16}$/)
  expect(out.unresolved).toEqual([])
  expect(out.recovered.map(one => [one.id, one.kind, one.state])).toEqual([[said.id, 'user', 'queued'], [owedItemId('t-5'), 'bot_reply', 'queued'], [due.id, 'scheduled', 'queued']])
  expect(out.recovered[0]).toMatchObject({ text: said.text, request: { attachments: ['f-1'] }, createdAt: said.createdAt })
  expect((await claimNext(paths, 'b1'))?.id).toBe(said.id)
  expect((await claimNext(paths, 'b1'))).toBeUndefined()
  await finish(paths, 'b1', said.id, 'done')
  expect((await claimNext(paths, 'b1'))?.id).toBe(owedItemId('t-5'))
  await finish(paths, 'b1', owedItemId('t-5'), 'done')
  expect((await claimNext(paths, 'b1'))?.id).toBe(due.id)
  await finish(paths, 'b1', due.id, 'done')
  expect(await claimNext(paths, 'b1')).toBeUndefined()
  let asked = 0
  expect((await recoverInbox(paths, 'b1', async () => { asked++; return records })).quarantined).toBe('')
  expect(asked).toBe(0)
})

test('a truncated file gives back its complete items with their states', async () => {
  const paths = await desk()
  const first = await added(paths, { botId: 'b1', kind: 'user', text: '괄호 { 와 따옴표 " 가 든 말', from: { id: 'x', name: '중첩 {값}' } }, day(0))
  await added(paths, { botId: 'b1', kind: 'scheduled', text: '저녁 정리' }, day(1))
  const cut = await added(paths, { botId: 'b1', kind: 'bot', text: '잘려 나갈 항목' }, day(2))
  await claimNext(paths, 'b1')
  const whole = await readFile(inboxFile(paths, 'b1'), 'utf8')
  await writeFile(inboxFile(paths, 'b1'), whole.slice(0, whole.lastIndexOf('잘려') + 2))
  const out = await recoverInbox(paths, 'b1', async () => noRecords)
  expect(out.recovered).toEqual([cut])
  expect((await stored(paths, 'b1')).items.map(one => [one.text, one.state])).toEqual([[first.text, 'claimed'], ['저녁 정리', 'queued'], ['잘려 나갈 항목', 'queued']])
  expect((await readdir(dirname(inboxFile(paths, 'b1')))).filter(name => name.includes('.corrupt-'))).toHaveLength(1)
})

test('a turn whose task already ended is not run again, and one still open keeps its task', async () => {
  const paths = await desk()
  await appendBotTurn(paths, 'b1', { role: 'user', text: '이미 답한 말', at: day(0).toISOString(), inbox: 'i-old', key: inboxTurnKey('i-old') })
  await appendBotTurn(paths, 'b1', { role: 'user', text: '하던 중인 말', at: day(1).toISOString(), inbox: 'i-live', key: inboxTurnKey('i-live') })
  await mkdir(dirname(inboxFile(paths, 'b1')), { recursive: true })
  await writeFile(inboxFile(paths, 'b1'), garbage)
  const tasks = [owedTask('t-1', 'b1', { state: 'done', inbox: 'i-old' }), owedTask('t-2', 'b1', { state: 'running', inbox: 'i-live' })]
  const out = await recoverInbox(paths, 'b1', async () => ({ turns: await readBotTranscript(paths, 'b1'), tasks, lostFiles: new Set(), owed: () => false }))
  expect(out.recovered.map(one => [one.id, one.state, one.taskId])).toEqual([['i-old', 'done', 't-1'], ['i-live', 'queued', 't-2']])
  expect((await claimNext(paths, 'b1'))?.id).toBe('i-live')
  expect(await claimNext(paths, 'b1')).toBeUndefined()
})

test('a message whose file is gone is listed as unresolved and not queued', async () => {
  const paths = await desk()
  await appendBotTurn(paths, 'b1', { role: 'user', text: '이 계약서 요약해 줘', at: day(0).toISOString(), attachments: ['f-gone'], inbox: 'i-file', key: inboxTurnKey('i-file') })
  await mkdir(dirname(inboxFile(paths, 'b1')), { recursive: true })
  await writeFile(inboxFile(paths, 'b1'), garbage)
  const out = await recoverInbox(paths, 'b1', async () => ({ turns: await readBotTranscript(paths, 'b1'), tasks: [], lostFiles: new Set(['f-gone']), owed: () => false }))
  expect(out.unresolved).toEqual([{ id: 'i-file', botId: 'b1', at: day(0).toISOString(), reason: 'file' }])
  expect(await openItems(paths, 'b1')).toEqual([])
})

test('the bad file is not written over when recovery itself throws', async () => {
  const paths = await desk()
  await mkdir(dirname(inboxFile(paths, 'b1')), { recursive: true })
  await writeFile(inboxFile(paths, 'b1'), garbage)
  await expect(recoverInbox(paths, 'b1', async () => { throw new Error('the transcript could not be read') })).rejects.toThrow(/transcript/)
  expect((await readFile(inboxFile(paths, 'b1'))).equals(garbage)).toBe(true)
  await expect(claimNext(paths, 'b1')).rejects.toThrow(/could not be read/)
})

test('a stored turn that waited moves to the end of the thread, once', async () => {
  const paths = await desk()
  const at = day(0).toISOString()
  await appendBotTurn(paths, 'b1', { role: 'user', text: '먼저 물은 것', at })
  await appendBotTurn(paths, 'b1', { role: 'user', text: '기다린 말', at, inbox: 'i-9', key: inboxTurnKey('i-9') })
  await appendBotTurn(paths, 'b1', { role: 'assistant', text: '먼저 물은 것의 답', at })
  expect(await moveBotTurnLast(paths, 'b1', inboxTurnKey('i-9'))).toBe(true)
  const turns = await readBotTranscript(paths, 'b1')
  expect(turns.map(turn => [turn.text, turn.aside, turn.inbox])).toEqual([['먼저 물은 것', undefined, undefined], ['먼저 물은 것의 답', undefined, undefined], ['기다린 말', undefined, 'i-9']])
  expect(new Set(turns.map(turn => turn.id)).size).toBe(3)
  expect(await moveBotTurnLast(paths, 'b1', inboxTurnKey('i-9'))).toBe(false)
  expect(await moveBotTurnLast(paths, 'b1', inboxTurnKey('i-none'))).toBe(false)
  expect((await readBotTranscript(paths, 'b1')).map(turn => turn.text)).toEqual(['먼저 물은 것', '먼저 물은 것의 답', '기다린 말'])
})

test('a turn that waited moves to the end with every waiting message typed after it still behind it, and a message a turn already took stays where it is', async () => {
  const paths = await desk()
  const at = day(0).toISOString()
  const waits = (text: string, id: string, aside = false) => appendBotTurn(paths, 'b1', { role: 'user', text, at, inbox: id, key: inboxTurnKey(id), ...(aside ? { aside: true } : {}) })
  await appendBotTurn(paths, 'b1', { role: 'user', text: '장 볼 것 적어 줘', at })
  await waits('우유도', 'i-1')
  await waits('이미 읽은 말', 'i-0', true)
  await waits('달걀은 몇 개?', 'i-2')
  await appendBotTurn(paths, 'b1', { role: 'assistant', text: '적었어요.', at })
  await waits('빵도 살까?', 'i-3')
  expect(await moveBotTurnLast(paths, 'b1', inboxTurnKey('i-1'))).toBe(true)
  expect((await readBotTranscript(paths, 'b1')).map(turn => turn.text)).toEqual(['장 볼 것 적어 줘', '이미 읽은 말', '적었어요.', '우유도', '달걀은 몇 개?', '빵도 살까?'])
  expect(await moveBotTurnLast(paths, 'b1', inboxTurnKey('i-1'))).toBe(false)
})

test('items made in the same instant keep the order they were made in', async () => {
  const paths = await desk()
  const now = day(3)
  const ids: string[] = []
  for (let n = 0; n < 12; n++) ids.push((await added(paths, { botId: 'b1', kind: 'user', text: `같은 순간 ${n}` }, now)).id)
  expect([...ids].sort()).toEqual(ids)
  const claimed: string[] = []
  for (let next = await claimNext(paths, 'b1'); next; next = await claimNext(paths, 'b1')) { claimed.push(next.text); await finish(paths, 'b1', next.id, 'done') }
  expect(claimed).toEqual(Array.from({ length: 12 }, (_, n) => `같은 순간 ${n}`))
})

const part = (id: string, state: NonNullable<DelegatedTask['team']>['members'][number]['state']): NonNullable<DelegatedTask['team']>['members'][number] => ({ id, parentId: null, depth: 1, role: '다온', brief: '답사 버스 견적', botId: 'b2', state, sessionKey: '', hiredAt: day(0).toISOString() })
const handed = (id: string, botId: string, state: DelegatedTask['state'], from: NonNullable<DelegatedTask['from']>): DelegatedTask => owedTask(id, botId, { state, from, finishedAt: day(2).toISOString() })

test('a hand-back whose reply was lost with the file comes back for the part still open at the sender', async () => {
  const paths = await desk()
  await appendBotTurn(paths, 'b1', { role: 'user', text: '버스는 몇 인승이 좋을까', at: day(3).toISOString(), inbox: 'i-ask', key: inboxTurnKey('i-ask') })
  await mkdir(dirname(inboxFile(paths, 'b1')), { recursive: true })
  await writeFile(inboxFile(paths, 'b1'), garbage)
  const to = (job: string, at: string, botId = 'b1') => ({ botId, job, part: at, hop: 1, root: job, path: [botId] })
  const tasks = [
    owedTask('j-1', 'b1', { team: { members: [part('m1', 'working'), part('m2', 'done'), part('m3', 'hired'), part('m4', 'waiting')], hires: 4, maxHires: 6, maxDepth: 2, big: false } }),
    owedTask('j-2', 'b1', { state: 'done', team: { members: [part('m1', 'done')], hires: 1, maxHires: 6, maxDepth: 2, big: false } }),
    handed('r-1', 'b2', 'done', to('j-1', 'm1')),
    handed('r-2', 'b2', 'done', to('j-1', 'm2')),
    handed('r-3', 'b3', 'running', to('j-1', 'm3')),
    handed('r-4', 'b3', 'failed', to('j-1', 'm4')),
    handed('r-5', 'b2', 'done', to('j-2', 'm1')),
    handed('r-6', 'b2', 'done', to('j-9', 'm1')),
    handed('r-7', 'b2', 'stopped', to('j-1', 'm1', 'b4')),
  ]
  const out = await recoverInbox(paths, 'b1', async () => ({ turns: await readBotTranscript(paths, 'b1', Infinity), tasks, lostFiles: new Set(), owed: () => false }))
  expect(out.recovered.map(one => [one.id, one.kind, one.state, one.replyTo, one.reply])).toEqual([
    ['i-ask', 'user', 'queued', undefined, undefined],
    ['reply:j-1:m1', 'bot_reply', 'queued', { botId: 'b1', job: 'j-1', part: 'm1' }, { state: 'done' }],
    ['reply:j-1:m4', 'bot_reply', 'queued', { botId: 'b1', job: 'j-1', part: 'm4' }, { state: 'failed', cause: 'other' }],
  ])
  expect(out.recovered[1]!.createdAt).toBe(day(2).toISOString())
  const order: string[] = []
  for (let next = await claimNext(paths, 'b1'); next; next = await claimNext(paths, 'b1')) { order.push(next.id); await finish(paths, 'b1', next.id, 'done') }
  expect(order).toEqual(['i-ask', 'reply:j-1:m1', 'reply:j-1:m4'])
  await writeFile(inboxFile(paths, 'b1'), garbage)
  expect((await recoverInbox(paths, 'b1', async () => ({ turns: [], tasks, lostFiles: new Set(), owed: () => false }))).recovered.map(one => one.id)).toEqual(['reply:j-1:m1', 'reply:j-1:m4'])
})

test('a request the other bot gave up on comes back after its reply was lost as failed with its reason or as nothing found, never as stopped, and a second try gets a reply of its own', async () => {
  const paths = await desk()
  await mkdir(dirname(inboxFile(paths, 'b1')), { recursive: true })
  await writeFile(inboxFile(paths, 'b1'), garbage)
  const to = (at: string, attempt?: number) => ({ botId: 'b1', job: 'j-1', part: at, hop: 1, root: 'j-1', path: ['b1'], ...(attempt ? { attempt } : {}) })
  const tasks = [
    owedTask('j-1', 'b1', { team: { members: [part('m1', 'working'), part('m2', 'working'), part('m3', 'working'), { ...part('m4', 'working'), attempts: [{ by: '다온', ended: 'error' }] }], hires: 4, maxHires: 6, maxDepth: 2, big: false } }),
    { ...handed('r-1', 'b2', 'stopped', to('m1')), gaveUp: { as: 'failed' as const, cause: 'page-tool' as const, line: 'no browser' } },
    { ...handed('r-2', 'b2', 'stopped', to('m2')), gaveUp: { as: 'nothing' as const } },
    handed('r-3', 'b2', 'stopped', to('m3')),
    { ...handed('r-4', 'b2', 'stopped', to('m4')), gaveUp: { as: 'failed' as const, cause: 'offline' as const } },
    handed('r-5', 'b2', 'done', to('m4', 1)),
  ]
  const out = await recoverInbox(paths, 'b1', async () => ({ turns: [], tasks, lostFiles: new Set(), owed: () => false }))
  expect(out.recovered.map(one => [one.id, one.replyTo?.attempt, one.reply])).toEqual([
    ['reply:j-1:m1', undefined, { state: 'failed', cause: 'page-tool', line: 'no browser' }],
    ['reply:j-1:m2', undefined, { state: 'nothing' }],
    ['reply:j-1:m3', undefined, { state: 'stopped' }],
    ['reply:j-1:m4', undefined, { state: 'failed', cause: 'offline' }],
    ['reply:j-1:m4:1', 1, { state: 'done' }],
  ])
})

test('a message still waiting is kept through compaction however many turns came after it, and recovery finds it', async () => {
  const paths = await desk()
  await appendBotTurn(paths, 'b1', { role: 'user', text: '창고 열쇠 어디 뒀는지 알려줘', at: day(0).toISOString(), inbox: 'i-far', key: inboxTurnKey('i-far') })
  await appendBotTurn(paths, 'b1', { role: 'user', text: '읽지 못한 옛 말', at: day(0).toISOString(), unresolved: true, key: inboxTurnKey('i-gone') })
  const chat = `${dirname(dirname(inboxFile(paths, 'b1')))}/bot-chats/b1.jsonl`
  await writeFile(chat, `${await readFile(chat, 'utf8')}${Array.from({ length: 450 }, (_, i) => JSON.stringify({ role: i % 2 ? 'assistant' : 'user', text: `${i}:${'가'.repeat(2000)}`, at: day(1).toISOString() })).join('\n')}\n`)
  await appendBotTurn(paths, 'b1', { role: 'assistant', text: '마지막 말', at: day(2).toISOString() })
  const all = await readBotTranscript(paths, 'b1', Infinity)
  expect(all).toHaveLength(402)
  expect(all.slice(0, 2).map(turn => [turn.inbox, turn.unresolved])).toEqual([['i-far', undefined], [undefined, true]])
  expect((await readBotTranscript(paths, 'b1')).some(turn => turn.inbox)).toBe(false)
  await mkdir(dirname(inboxFile(paths, 'b1')), { recursive: true })
  await writeFile(inboxFile(paths, 'b1'), garbage)
  const out = await recoverInbox(paths, 'b1', async () => ({ turns: all, tasks: [], lostFiles: new Set(), owed: () => false }))
  expect(out.recovered.map(one => [one.id, one.state, one.text])).toEqual([['i-far', 'queued', '창고 열쇠 어디 뒀는지 알려줘']])
})

const KINDS = Object.keys(INBOX_PRIORITY) as InboxKind[]
const WINDOWS = [40, 400]

test('an item of every kind comes back after the inbox file is made unreadable, runs once, and is not rebuilt after it ended', async () => {
  const paths = await desk()
  const job = owedTask('j-own', 'b1', { team: { members: [part('m1', 'working')], hires: 1, maxHires: 6, maxDepth: 2, big: false } })
  const tasks = [owedTask('t-owed', 'b1'), job, handed('r-own', 'b2', 'done', { botId: 'b1', job: job.id, part: 'm1', hop: 1, root: job.id, path: ['b1'] })]
  const ids: Record<string, InboxKind> = {}
  for (const [n, kind] of KINDS.entries()) for (const id of kind === 'bot_reply' ? [owedItemId('t-owed'), `reply:${job.id}:m1`] : [undefined]) {
    const item = await added(paths, { botId: 'b1', kind, text: kind === 'bot_reply' ? '' : `${kind} 종류의 일감`, ...(id ? { id } : {}) }, day(n))
    if (kind === 'user') await appendBotTurn(paths, 'b1', { role: 'user', text: item.text, at: item.createdAt, inbox: item.id, key: inboxTurnKey(item.id) })
    ids[item.id] = kind
  }
  expect(new Set(Object.values(ids))).toEqual(new Set(KINDS))
  const records = async (open: boolean): Promise<InboxRecords> => ({ turns: await readBotTranscript(paths, 'b1', Infinity), tasks: open ? tasks : [], lostFiles: new Set(), owed: task => open && task.id === 't-owed' })
  for (const claimed of [false, true]) {
    if (claimed) await claimNext(paths, 'b1')
    await writeFile(inboxFile(paths, 'b1'), garbage)
    const out = await recoverInbox(paths, 'b1', () => records(true))
    expect(out.unresolved).toEqual([])
    expect(Object.fromEntries(out.recovered.map(one => [one.id, one.kind]))).toEqual(ids)
    expect(out.recovered.map(one => one.state)).toEqual(Object.keys(ids).map(() => 'queued'))
  }
  const ran: InboxKind[] = []
  for (let next = await claimNext(paths, 'b1'); next; next = await claimNext(paths, 'b1')) { ran.push(next.kind); await finish(paths, 'b1', next.id, 'done') }
  expect(ran).toEqual(Object.values(ids).sort((a, b) => INBOX_PRIORITY[a] - INBOX_PRIORITY[b]))
  await writeFile(inboxFile(paths, 'b1'), garbage)
  expect((await recoverInbox(paths, 'b1', () => records(false))).recovered).toEqual([])
})

test('an item closed at the attempts cap, and one whose job already ended, is not rebuilt from its kept record', async () => {
  const paths = await desk()
  for (const kind of KINDS.filter(one => one !== 'user' && one !== 'bot_reply')) {
    const capped = await added(paths, { botId: kind, kind, text: '두 번 멈춘 일감' }, day(0))
    for (let attempt = 0; attempt < INBOX_MAX_ATTEMPTS; attempt++) { await claimNext(paths, kind); await requeueClaimed(paths) }
    const ended = await added(paths, { botId: kind, kind, text: '이미 끝난 일감', id: `again:${kind}` }, day(1))
    const live = await added(paths, { botId: kind, kind, text: '아직 하는 일감' }, day(2))
    await writeFile(inboxFile(paths, kind), garbage)
    const tasks = [owedTask('t-before', kind, { state: 'done', inbox: ended.id, createdAt: day(-3).toISOString() }), owedTask('t-live', kind, { state: 'running', inbox: live.id, createdAt: day(2).toISOString() })]
    const first = await recoverInbox(paths, kind, async () => ({ turns: [], tasks, lostFiles: new Set(), owed: () => false }))
    expect(first.recovered.map(one => [one.id, one.taskId])).toEqual([[ended.id, undefined], [live.id, 't-live']])
    expect(first.recovered.map(one => one.id)).not.toContain(capped.id)
    await writeFile(inboxFile(paths, kind), garbage)
    const then = await recoverInbox(paths, kind, async () => ({ turns: [], tasks: [...tasks, owedTask('t-after', kind, { state: 'done', inbox: ended.id, createdAt: day(1).toISOString() })], lostFiles: new Set(), owed: () => false }))
    expect(then.recovered.map(one => one.id)).toEqual([live.id])
  }
})

test.each(WINDOWS)('a waiting message and an unread one %i turns back are still read with the newest turns, and recovery finds the waiting one', async depth => {
  const paths = await desk()
  await appendBotTurn(paths, 'b1', { role: 'user', text: '옥상 화분 분갈이 날짜 잡아줘', at: day(0).toISOString(), inbox: 'i-deep', key: inboxTurnKey('i-deep') })
  await appendBotTurn(paths, 'b1', { role: 'user', text: '끝내 못 읽은 말', at: day(0).toISOString(), unresolved: true, key: inboxTurnKey('i-lost') })
  for (let n = 0; n < depth + 5; n++) await appendBotTurn(paths, 'b1', { role: n % 2 ? 'assistant' : 'user', text: `그 뒤에 오간 말 ${n}`, at: day(1).toISOString() })
  expect((await readBotTranscript(paths, 'b1', depth)).some(turn => turn.inbox || turn.unresolved)).toBe(false)
  const read = await readBotTurnsWithUnanswered(paths, 'b1', depth)
  expect(read).toHaveLength(depth + 2)
  expect(read.slice(0, 2).map(turn => [turn.inbox, turn.unresolved])).toEqual([['i-deep', undefined], [undefined, true]])
  expect(read.slice(2)).toEqual(await readBotTranscript(paths, 'b1', depth))
  await mkdir(dirname(inboxFile(paths, 'b1')), { recursive: true })
  await writeFile(inboxFile(paths, 'b1'), garbage)
  const out = await recoverInbox(paths, 'b1', async () => ({ turns: await readBotTranscript(paths, 'b1', Infinity), tasks: [], lostFiles: new Set(), owed: () => false }))
  expect(out.recovered.map(one => [one.id, one.kind, one.state])).toEqual([['i-deep', 'user', 'queued']])
})

test('a waiting message of files alone comes back from the thread when the inbox cannot be read', async () => {
  const paths = await desk(), file = '3f2a9c1e-0000-4000-8000-00000000abcd-plan.pdf'
  await appendBotTurn(paths, 'b1', { role: 'user', text: '', at: day(0).toISOString(), attachments: [file], inbox: 'i-file', key: inboxTurnKey('i-file') })
  await mkdir(dirname(inboxFile(paths, 'b1')), { recursive: true })
  await writeFile(inboxFile(paths, 'b1'), garbage)
  const out = await recoverInbox(paths, 'b1', async () => ({ turns: await readBotTranscript(paths, 'b1'), tasks: [], lostFiles: new Set<string>(), owed: () => false }))
  expect(out.unresolved).toEqual([])
  expect(out.recovered).toMatchObject([{ id: 'i-file', text: '', request: { attachments: [file] } }])
})

test('the words a turn can take up are every plain message still waiting in the bot\'s own room, oldest first, and an aside is marked where it was stored', async () => {
  const paths = await desk()
  const say = async (n: number, text: string, extra: Partial<Parameters<typeof enqueue>[1]> = {}) => {
    const item = await added(paths, { botId: 'b1', kind: 'user', text, ...extra }, day(n))
    if (!item.room) await appendBotTurn(paths, 'b1', { role: 'user', text, at: item.createdAt, inbox: item.id, key: inboxTurnKey(item.id) })
    return item
  }
  await say(1, '짐 싸는 순서 알려 줘')
  expect((await claimNext(paths, 'b1'))?.text).toBe('짐 싸는 순서 알려 줘')
  await say(2, '책은 나중에')
  await say(3, '이 사진 봐 줘', { request: { attachments: ['file-1'] } })
  await say(4, '저녁 메뉴는?', { room: 'room-supper' })
  await added(paths, { botId: 'b1', kind: 'scheduled', text: '아침 날씨' }, day(4))
  await say(5, '그릇은 먼저')
  expect((await wordsToRead(paths, 'b1', undefined)).map(item => item.text)).toEqual(['책은 나중에', '그릇은 먼저'])
  expect((await readBotTranscript(paths, 'b1')).some(turn => turn.aside)).toBe(false)
  expect((await wordsToRead(paths, 'b1', { turn: 't-pack' })).map(item => item.text)).toEqual(['책은 나중에', '그릇은 먼저'])
  expect((await readBotTranscript(paths, 'b1')).map(turn => [turn.text, turn.aside, turn.turn])).toEqual([['짐 싸는 순서 알려 줘', undefined, undefined], ['책은 나중에', true, 't-pack'], ['이 사진 봐 줘', undefined, undefined], ['그릇은 먼저', true, 't-pack']])
})
