import { expect, test } from 'vitest'
import { claimNext, dropRequests, enqueue, finish, INBOX_OPEN_MAX, openItems, PEER_HISTORY_CHARS, PEER_HISTORY_TURNS, peerHistory, peerRefusal, peerRestart, replyItemId, type InboxItem, type PeerFacts, type PeerRefusal, type PeerThread } from '../src/bot-inbox.js'
import { createBot, readBotTranscript, type BotTurn } from '../src/bots.js'
import { assignTool, askPart, peerLanded, peerThread, sendPeer, teamContext, type AssignHost } from '../src/company-tools.js'
import { changeTasks, continuationPrompt, listTasks, peerItemId, restartJob, rootLeft, rootSpent, TASK_TOKEN_BUDGET, TEAM_MAX_HIRES, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { partView } from '../src/job-ledger.js'
import { briefKey } from '../src/sent-record.js'
import { LINK_PER_DAY, LINK_PER_HOUR, readLinks, type LinkExchange } from '../src/staff-link-policy.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const NOW = new Date(2026, 11, 15, 14, 0)
const at = NOW.toISOString()
const job = (id: string, botId: string, more: Partial<DelegatedTask> = {}): DelegatedTask => ({ id, goal: '봄 소풍 장소 고르기', botId, state: 'running', turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [], ...more })
const part = (id: string, more: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role: '도경', brief: '도시락 가게 세 곳', botId: 'b-dokyung', peer: { inbox: peerItemId('j-1', id) }, background: true, state: 'hired', sessionKey: '', hiredAt: at, ...more })
const team = (members: TeamMember[]) => ({ members, hires: 0, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false })
const request = (id: string, botId: string, thread: PeerThread, state: InboxItem['state'] = 'queued'): InboxItem => ({ id, botId, kind: 'bot', state, text: '', createdAt: at, attempts: 0, thread })
const delivered = (from: string, to: string, minutesAgo: number): LinkExchange => ({ at: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(), from, to, outcome: 'delivered' })
const BOTS = ['b-haram', 'b-dokyung', 'b-eunsol', 'b-chaeyun']
const thread = (more: Partial<PeerThread> = {}): PeerThread => ({ root: 'j-1', job: 'j-1', part: 'm1', hop: 1, path: ['b-haram'], ...more })
const facts = (more: Partial<PeerFacts> = {}): PeerFacts => ({ items: [], log: [], tasks: [job('j-1', 'b-haram')], bots: BOTS, ...more })

test('a request between bots is refused for each limit, in the fixed order, and passes when none applies', () => {
  const six = Array.from({ length: TEAM_MAX_HIRES }, (_, i) => request(`r${i}`, BOTS[1 + i % 3]!, thread({ part: `m${i}` })))
  const cases: [PeerRefusal | undefined, PeerThread, string, Partial<PeerFacts>][] = [
    [undefined, thread(), 'b-dokyung', {}],
    ['self', thread(), 'b-haram', {}],
    ['loop', thread({ hop: 2, path: ['b-haram', 'b-dokyung'] }), 'b-haram', {}],
    ['hop', thread({ hop: 3, path: ['b-haram', 'b-dokyung', 'b-eunsol'] }), 'b-chaeyun', {}],
    ['on-the-job', thread({ job: 't-2', hop: 2, path: ['b-haram', 'b-dokyung'] }), 'b-eunsol', { tasks: [job('j-1', 'b-haram', { team: team([part('m1'), part('m2', { role: '은솔', botId: 'b-eunsol', brief: '돗자리 대여점', state: 'done' })]) }), job('t-2', 'b-dokyung')] }],
    [undefined, thread({ hop: 1 }), 'b-eunsol', { tasks: [job('j-1', 'b-haram', { team: team([part('m1'), part('m2', { role: '은솔', botId: 'b-eunsol', brief: '돗자리 대여점' })]) })] }],
    [undefined, thread({ job: 't-2', hop: 2, path: ['b-haram', 'b-dokyung'] }), 'b-chaeyun', { tasks: [job('j-1', 'b-haram', { team: team([part('m1'), part('m2', { role: '은솔', botId: 'b-eunsol', brief: '돗자리 대여점' })]) }), job('t-2', 'b-dokyung')] }],
    [undefined, thread({ hop: 2, path: ['b-haram', 'b-dokyung'] }), 'b-eunsol', {}],
    ['open-limit', thread(), 'b-dokyung', { items: six }],
    [undefined, thread(), 'b-dokyung', { items: six.slice(1) }],
    [undefined, thread(), 'b-dokyung', { items: six.map(one => ({ ...one, state: 'done' as const })) }],
    ['open-limit', thread(), 'b-dokyung', { items: six.slice(2), tasks: [job('j-1', 'b-haram', { team: team([part('h1', { botId: undefined, peer: undefined, sessionKey: 's1', state: 'working' }), part('f1', { botId: undefined, peer: undefined, friend: 'f', sessionKey: 's2' })]) })] }],
    [undefined, thread(), 'b-dokyung', { items: six, note: true }],
    ['pair-limit', thread(), 'b-dokyung', { log: Array.from({ length: LINK_PER_HOUR }, (_, i) => delivered('b-haram', 'b-dokyung', i + 1)) }],
    [undefined, thread(), 'b-dokyung', { log: Array.from({ length: LINK_PER_HOUR }, (_, i) => delivered('b-haram', 'b-dokyung', i + 61)) }],
    [undefined, thread(), 'b-eunsol', { log: Array.from({ length: LINK_PER_HOUR }, (_, i) => delivered('b-haram', 'b-dokyung', i + 1)) }],
    ['pair-limit', thread(), 'b-dokyung', { log: [delivered('b-haram', 'b-dokyung', 5), delivered('b-haram', 'b-dokyung', 9)], perHour: 2 }],
    ['daily-limit', thread(), 'b-dokyung', { log: Array.from({ length: LINK_PER_DAY }, (_, i) => delivered('b-eunsol', 'b-chaeyun', 90 + i)) }],
    [undefined, thread(), 'b-dokyung', { log: Array.from({ length: LINK_PER_HOUR }, (_, i) => delivered('b-haram', 'b-dokyung', i + 1)), split: true }],
    [undefined, thread(), 'b-dokyung', { log: Array.from({ length: LINK_PER_DAY }, (_, i) => delivered('b-eunsol', 'b-chaeyun', 90 + i)), split: true }],
    [undefined, thread(), 'b-dokyung', { log: Array.from({ length: LINK_PER_DAY }, (_, i) => ({ ...delivered('b-haram', 'b-dokyung', i + 1), split: true as const })) }],
    ['pair-limit', thread(), 'b-dokyung', { log: Array.from({ length: LINK_PER_HOUR * 2 }, (_, i) => ({ ...delivered('b-haram', 'b-dokyung', i + 1), ...(i % 2 ? { split: true as const } : {}) })) }],
    ['open-limit', thread(), 'b-dokyung', { items: six, split: true }],
    ['budget', thread(), 'b-dokyung', { tasks: [job('j-1', 'b-haram', { tokensUsed: 200_000 }), job('t-2', 'b-eunsol', { tokensUsed: TASK_TOKEN_BUDGET - 200_000, from: { botId: 'b-haram', job: 'j-1', part: 'm9', hop: 1, root: 'j-1', path: ['b-haram'] } })] }],
    ['target-gone', thread(), 'b-archived', {}],
    ['inbox-full', thread(), 'b-dokyung', { items: Array.from({ length: INBOX_OPEN_MAX }, (_, i) => ({ ...request(`s${i}`, 'b-dokyung', thread()), kind: 'scheduled' as const, thread: undefined })) as InboxItem[] }],
    ...(['done', 'failed', 'stopped'] as const).map((state): [PeerRefusal, PeerThread, string, Partial<PeerFacts>] => ['target-gone', thread(), 'b-dokyung', { tasks: [job('j-1', 'b-haram', { state })], note: true }]),
    ['target-gone', thread({ root: 'j-0', job: 'j-1', hop: 2 }), 'b-dokyung', { tasks: [job('j-0', 'b-chaeyun'), job('j-1', 'b-haram', { state: 'stopped' })] }],
    ['self', thread({ hop: 3 }), 'b-haram', { items: six, bots: [] }],
    ['loop', thread({ hop: 3, path: ['b-haram', 'b-dokyung'] }), 'b-haram', { items: six, bots: [] }],
    ['hop', thread({ hop: 3 }), 'b-gone', { items: six, bots: [] }],
  ]
  for (const [reason, given, to, more] of cases) expect(peerRefusal(given, to, facts(more), NOW), `${reason} → ${to}`).toBe(reason)
})

test('tokens are counted per root: three jobs of one root share one budget and another root is untouched', () => {
  const from = (jobId: string) => ({ botId: 'b-haram', job: jobId, part: 'm1', hop: 1, root: 'j-1', path: ['b-haram'] })
  const tasks = [job('j-1', 'b-haram', { tokensUsed: 120_000 }), job('t-2', 'b-dokyung', { tokensUsed: 90_000, from: from('j-1') }), job('t-3', 'b-eunsol', { tokensUsed: 40_000, from: { ...from('t-2'), hop: 2 } }), job('j-9', 'b-haram', { tokensUsed: 7 })]
  expect(rootSpent(tasks, 'j-1')).toBe(250_000)
  expect(rootLeft(tasks, 'j-1')).toBe(TASK_TOKEN_BUDGET - 250_000)
  expect(rootSpent(tasks, 'j-9')).toBe(7)
})

async function desk() {
  const paths = await initVault(await tmpVaultRoot('peer-request'), { git: false })
  const haram = await createBot(paths, { name: '하람' }), dokyung = await createBot(paths, { name: '도경' }), eunsol = await createBot(paths, { name: '은솔' }), chaeyun = await createBot(paths, { name: '채윤' })
  const task = job('j-1', haram.id)
  await changeTasks(paths, tasks => { tasks.push(task) })
  const who = (bot: { id: string; name: string }) => ({ id: bot.id, name: bot.name })
  const send = (to: { id: string; name: string }, id: string, brief: string, more: { note?: true } = {}) => sendPeer(paths, { task, part: { id, brief }, from: who(haram), to: who(to), ...more })
  return { paths, haram, dokyung, eunsol, chaeyun, task, who, send }
}

test('a sent request is in the receiver\'s inbox once, with its marker, its brief and one log line; sending it again changes nothing', async () => {
  const o = await desk()
  const sent = await o.send(o.dokyung, 'm1', '도시락 가게 세 곳')
  expect(sent.ok && sent.item).toMatchObject({ id: peerItemId('j-1', 'm1'), kind: 'bot', state: 'queued', replyExpected: true, from: { name: '하람' }, thread: { root: 'j-1', job: 'j-1', part: 'm1', hop: 1, path: [o.haram.id] } })
  expect((await o.send(o.dokyung, 'm1', '도시락 가게 세 곳'))).toMatchObject({ ok: true, existing: true })
  expect((await openItems(o.paths, o.dokyung.id)).map(item => item.id)).toEqual([peerItemId('j-1', 'm1')])
  expect((await readBotTranscript(o.paths, o.haram.id)).map(turn => turn.sent && [turn.sent.to?.name, turn.sent.state, turn.sent.parts])).toEqual([['도경', 'running', ['m1']]])
  expect((await readBotTranscript(o.paths, o.dokyung.id)).map(turn => [turn.role, turn.text, turn.by?.name, turn.key])).toEqual([['user', '도시락 가게 세 곳', '하람', briefKey('j-1', 'm1')]])
  expect((await readLinks(o.paths)).log.map(one => [one.from, one.to, one.outcome])).toEqual([[o.haram.id, o.dokyung.id, 'delivered']])
  await claimNext(o.paths, o.dokyung.id)
  await finish(o.paths, o.dokyung.id, peerItemId('j-1', 'm1'), 'done')
  expect(await o.send(o.dokyung, 'm1', '도시락 가게 세 곳')).toMatchObject({ ok: true, existing: true })
  expect(await openItems(o.paths, o.dokyung.id)).toEqual([])
})

test('a request to a bot that is already working reads queued on its marker', async () => {
  const o = await desk()
  await enqueue(o.paths, { botId: o.dokyung.id, kind: 'user', text: '주말 날씨 어때' })
  await claimNext(o.paths, o.dokyung.id)
  await o.send(o.dokyung, 'm1', '도시락 가게 세 곳')
  expect((await readBotTranscript(o.paths, o.haram.id))[0]!.sent!.state).toBe('queued')
  expect(partView(part('m1'))).toBe('queued')
  expect(partView(part('m1', { state: 'working' }))).toBe('running')
})

test('a refused request leaves nothing behind: no item, no marker, no brief, no log line', async () => {
  const o = await desk()
  expect(await o.send(o.haram, 'm1', '내가 나한테')).toEqual({ ok: false, reason: 'self' })
  for (let i = 0; i < LINK_PER_HOUR; i++) expect((await o.send(o.dokyung, `m${i + 2}`, `가게 ${i}`)).ok).toBe(true)
  const before = { links: (await readLinks(o.paths)).log.length, lead: (await readBotTranscript(o.paths, o.haram.id)).length, room: (await readBotTranscript(o.paths, o.dokyung.id)).length }
  expect(await o.send(o.dokyung, 'm9', '일곱 번째')).toEqual({ ok: false, reason: 'open-limit' })
  for (const item of await openItems(o.paths, o.dokyung.id)) await finish(o.paths, o.dokyung.id, item.id, 'done')
  expect(await o.send(o.dokyung, 'm9', '일곱 번째')).toEqual({ ok: false, reason: 'pair-limit' })
  expect({ links: (await readLinks(o.paths)).log.length, lead: (await readBotTranscript(o.paths, o.haram.id)).length, room: (await readBotTranscript(o.paths, o.dokyung.id)).length }).toEqual(before)
  expect(await openItems(o.paths, o.haram.id)).toEqual([])
})

test('a note that expects no reply is written in the room, counted for the pair, and can never be claimed', async () => {
  const o = await desk()
  const note = await o.send(o.eunsol, 'n1', '내일 회의는 3시로 옮겼어요', { note: true })
  expect(note.ok && note.item.state).toBe('done')
  expect(await claimNext(o.paths, o.eunsol.id)).toBeUndefined()
  expect(await openItems(o.paths, o.eunsol.id)).toEqual([])
  expect((await readBotTranscript(o.paths, o.eunsol.id)).map(turn => [turn.text, turn.by?.name])).toEqual([['내일 회의는 3시로 옮겼어요', '하람']])
  expect((await readBotTranscript(o.paths, o.haram.id))[0]!.sent!.state).toBe('done')
  expect((await readLinks(o.paths)).log).toHaveLength(1)
})

test('a reply id is taken once: a second reply for the same part, also after the first closed, is a no-op', async () => {
  const o = await desk()
  const reply = (state: 'done' | 'failed') => enqueue(o.paths, { id: replyItemId('j-1', 'm1'), botId: o.haram.id, kind: 'bot_reply', text: '', replyTo: { botId: o.haram.id, job: 'j-1', part: 'm1' }, reply: { state } })
  expect(await reply('done')).toMatchObject({ ok: true, item: { reply: { state: 'done' } } })
  expect(await reply('failed')).toMatchObject({ ok: true, existing: true, item: { reply: { state: 'done' } } })
  await claimNext(o.paths, o.haram.id)
  await finish(o.paths, o.haram.id, replyItemId('j-1', 'm1'), 'done')
  expect(await reply('failed')).toMatchObject({ ok: true, existing: true })
  expect(await openItems(o.paths, o.haram.id)).toEqual([])
})

test('a hand-back lands once: the second landing, a landing on a stopped job and one for a part that is not open change nothing', () => {
  const task = job('j-1', 'b-haram', { team: team([part('m1', { state: 'working' }), part('m2', { state: 'working' }), part('m3', { state: 'waiting' }), part('m4', { state: 'working' })]) })
  const back = { state: 'done' as const, handBack: { items: [{ text: '솔밭 도시락', sources: ['https://lunch.example/sol'] }], status: 'done' as const } }
  expect(peerLanded(task, 'm1', back, at)).toBe('joined')
  expect(task.team!.members[0]).toMatchObject({ state: 'done', result: '솔밭 도시락', sources: ['https://lunch.example/sol'] })
  const once = structuredClone(task)
  expect(peerLanded(task, 'm1', { state: 'failed' }, at)).toBeUndefined()
  expect(peerLanded(task, 'm8', back, at)).toBeUndefined()
  expect(task).toEqual(once)
  expect(peerLanded(task, 'm2', { state: 'done', answer: '세 곳 다 문 닫았어요' }, at)).toBe('joined')
  expect(task.team!.members[1]).toMatchObject({ state: 'done', result: '세 곳 다 문 닫았어요' })
  expect(peerLanded(task, 'm3', { state: 'stopped' }, at)).toBe('late')
  expect(task.team!.members[2]).toMatchObject({ state: 'failed', ended: 'stopped' })
  expect(peerLanded(task, 'm4', { state: 'done', answer: '  ' }, at)).toBe('joined')
  expect(task.team!.members[3]).toMatchObject({ state: 'failed', ended: 'no-result' })
  const stopped = job('j-2', 'b-haram', { state: 'stopped', team: team([part('m1', { state: 'working' })]) })
  expect(peerLanded(stopped, 'm1', back, at)).toBeUndefined()
})

test('a named part has no session of its own, and a stored team that gives it one is not read', async () => {
  const o = await desk()
  const task = job('j-5', o.haram.id)
  const id = askPart(task, o.who(o.dokyung), '김밥집 영업시간', at)
  expect(task.team!.members[0]).toMatchObject({ id, botId: o.dokyung.id, sessionKey: '', peer: { inbox: peerItemId('j-5', id) }, askedBy: o.haram.id })
  const bad = job('j-6', o.haram.id, { team: team([part('m1', { sessionKey: 'team-j-6-m1' })]) }), bare = job('j-7', o.haram.id, { team: team([part('m1', { peer: undefined, botId: undefined, sessionKey: '' })]) })
  await changeTasks(o.paths, tasks => { tasks.push(task, bad, bare) })
  expect((await listTasks(o.paths)).map(one => one.id)).toEqual(['j-1', 'j-5'])
})

test('three named parts of one assign are sent before the tool returns, and a refused one leaves no member', async () => {
  const o = await desk()
  const task = (await listTasks(o.paths))[0]!, later: string[][] = [], sent: string[] = []
  const host: AssignHost = {
    self: o.haram.id,
    change: async work => work(task, [task]),
    release: async () => undefined,
    later: async ids => { later.push(ids) },
    running: async () => [],
    peer: async (to, piece) => { sent.push(`${to.name}:${piece.id}`); return to.id === o.eunsol.id ? { ok: false, reason: 'pair-limit' } : { ok: true, item: request(piece.id, to.id, peerThread(task, piece.id)), position: 1 } },
    job: () => ({ change: async work => work(task, [task]), later: async ids => { later.push(ids) } }),
  }
  const out = JSON.parse(await assignTool(o.paths, host, () => {}).run({ ask: '소풍 준비', parts: [{ who: '도경', brief: '도시락 가게 세 곳' }, { who: '은솔', brief: '돗자리 대여' }, { who: '채윤', brief: '버스 시간표' }] }, { task: '' })) as { started: { who: string }[]; refused: { who: string; reason: string }[] }
  expect(sent).toEqual(['도경:m1', '은솔:m2', '채윤:m3'])
  expect(out.started.map(one => one.who)).toEqual(['도경', '채윤'])
  expect(out.refused).toEqual([{ who: '은솔', reason: 'pair-limit' }])
  expect(task.team!.members.map(m => [m.id, m.role, m.sessionKey, !!m.peer])).toEqual([['m1', '도경', '', true], ['m3', '채윤', '', true]])
  expect(later).toEqual([['m1', 'm3']])
  expect(JSON.parse(await assignTool(o.paths, host, () => {}).run({ ask: '혼자', parts: [{ who: '하람', brief: '내 일' }] }, { task: '' }))).toMatchObject({ started: [], refused: [{ who: '하람', reason: 'self' }] })
})

test('a stop drops the waiting requests of a job, reports the one that is running, and leaves other jobs alone', async () => {
  const o = await desk()
  await o.send(o.dokyung, 'm1', '도시락')
  await o.send(o.eunsol, 'm2', '돗자리')
  await sendPeer(o.paths, { task: job('j-other', o.haram.id), part: { id: 'm1', brief: '다른 일' }, from: o.who(o.haram), to: o.who(o.eunsol) })
  await claimNext(o.paths, o.dokyung.id)
  const out = await dropRequests(o.paths, ['j-1'])
  expect(out.running.map(item => item.id)).toEqual([peerItemId('j-1', 'm1')])
  expect(out.dropped.map(item => item.id)).toEqual([peerItemId('j-1', 'm2')])
  expect((await openItems(o.paths)).map(item => [item.id, item.state]).sort()).toEqual([[peerItemId('j-1', 'm1'), 'claimed'], [peerItemId('j-other', 'm1'), 'queued']])
})

test('what a restart does with a named part follows its request: open waits, done lands, anything else ends', () => {
  expect([undefined, { state: 'queued' as const }, { state: 'claimed' as const }, { state: 'waiting' as const }, { state: 'done' as const }, { state: 'failed' as const }, { state: 'dropped' as const }].map(peerRestart)).toEqual(['end', 'wait', 'wait', 'wait', 'land', 'end', 'end'])
  const open = job('j-1', 'b-haram', { state: 'waiting', awaitingEmployees: true, dueAt: new Date(NOW.getTime() + 20_000).toISOString(), team: team([part('m1', { state: 'working' }), part('m2'), part('m3', { state: 'working' })]) })
  expect(restartJob(open, NOW, [open], m => m.id === 'm3' ? 'end' : 'wait')).toBe('leave')
  expect(open.team!.members.map(m => [m.state, m.ended, m.late])).toEqual([['working', undefined, undefined], ['hired', undefined, undefined], ['failed', 'error', undefined]])
  expect(open).toMatchObject({ state: 'waiting', awaitingEmployees: true })
  const lost = job('j-3', 'b-haram', { state: 'waiting', awaitingEmployees: true, dueAt: new Date(NOW.getTime() + 20_000).toISOString(), team: team([part('m1', { state: 'working' }), part('m2', { state: 'done', result: '찾았어요' })]) })
  expect(restartJob(lost, NOW, [lost], () => 'end')).toBe('report')
  const overdue = job('j-2', 'b-haram', { state: 'waiting', awaitingEmployees: true, dueAt: new Date(NOW.getTime() - 1).toISOString(), team: team([part('m1', { state: 'working' })]) })
  restartJob(overdue, NOW)
  expect(overdue.team!.members[0]).toMatchObject({ state: 'working', late: true })
})

test('a receiver\'s history for a request is its own recent conversation, without rows that are not conversation and within both caps', () => {
  const turn = (text: string, more: Partial<BotTurn> = {}): BotTurn => ({ role: 'assistant', text, at, ...more })
  const rows = [turn('옛 요청', { role: 'user', by: { id: 'b-haram', name: '하람' } }), turn('하는 중', { progress: true }), turn('오류', { error: true }), turn('', { sent: { job: 'j', parts: ['m1'], state: 'done', to: { id: 'b', name: '은솔' } } }), turn('기다리는 말', { role: 'user', inbox: 'i-1' }), turn('지난주 답'), turn('질문', { role: 'user' })]
  expect(peerHistory(rows).map(one => one.text)).toEqual(['지난주 답', '질문'])
  const many = Array.from({ length: PEER_HISTORY_TURNS + 5 }, (_, i) => turn(`말 ${i}`))
  expect(peerHistory(many).map(one => one.text)).toEqual(many.slice(-PEER_HISTORY_TURNS).map(one => one.text))
  const long = Array.from({ length: 4 }, (_, i) => turn(`${i}`.repeat(PEER_HISTORY_CHARS / 2 - 1)))
  expect(peerHistory(long)).toHaveLength(2)
  expect(peerHistory([turn('x'.repeat(PEER_HISTORY_CHARS * 2))])).toHaveLength(1)
})

test('a bot whose job waits on its teammates reads as working in the team lines, and one that waits for the person as waiting for an answer', async () => {
  const o = await desk()
  const handedOut = job('j-w', o.haram.id, { state: 'waiting', awaitingEmployees: true, goal: '소풍 준비 나눠 맡기기' })
  expect(await teamContext(o.paths, o.dokyung.id, [handedOut])).toMatch(/- 하람\. Now: working on /)
  expect(await teamContext(o.paths, o.dokyung.id, [{ ...handedOut, awaitingEmployees: false }])).toMatch(/- 하람\. Now: waiting for an answer on /)
})

test('a long hand-back or answer from a teammate lands whole and reaches the result step whole', async () => {
  const long = (what: string) => Array.from({ length: 120 }, (_, i) => `${what} ${i + 1}호점은 주말에도 열고 단체 주문을 받아요.`).join('\n')
  const items = long('솔밭 도시락'), answer = long('들판 김밥')
  const task = job('j-long', 'b-haram', { team: team([part('m1', { state: 'working' }), part('m2', { state: 'working' })]) })
  expect(peerLanded(task, 'm1', { state: 'done', handBack: { items: [{ text: items, sources: ['https://lunch.example/sol'] }], status: 'done' } }, at)).toBe('joined')
  expect(peerLanded(task, 'm2', { state: 'done', answer }, at)).toBe('joined')
  expect(task.team!.members.map(m => m.result)).toEqual([items, answer])
  const o = await desk()
  await changeTasks(o.paths, tasks => { tasks.push(task) })
  const stored = (await listTasks(o.paths)).find(one => one.id === 'j-long')
  expect(stored!.team!.members.map(m => m.result)).toEqual([items, answer])
  const prompt = continuationPrompt(stored!, 'report')
  expect(prompt).toContain(items)
  expect(prompt).toContain(answer)
})
