import { expect, test } from 'vitest'
import { appendBotTurn, createBot, readBotTranscript, updateBot } from '../src/bots.js'
import { assignTool, type AssignHost } from '../src/company-tools.js'
import { listRows } from '../src/list-rows.js'
import { backKey, briefKey, handBackText, notePartEnd, recordSent } from '../src/sent-record.js'
import { releaseMember, TEAM_MAX_HIRES, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { handBackTool, memberLifecycle } from '../src/team-hire-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot, peerEnds } from './helpers.js'

const at = '2026-12-11T01:00:00.000Z'

async function desk() {
  const paths = await initVault(await tmpVaultRoot('sent-record'), { git: false })
  const lead = await updateBot(paths, (await createBot(paths, { name: '엔그램' })).id, { primary: true })
  const kim = await updateBot(paths, (await createBot(paths, { name: '지민' })).id, { label: '리서치 담당' })
  const park = await updateBot(paths, (await createBot(paths, { name: '서연' })).id, { label: '카피 담당' })
  const task = { id: 't1', goal: '숙소 조사', botId: lead.id, state: 'running', turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [] } as DelegatedTask
  const later: string[][] = []
  const host: AssignHost = {
    change: async work => work(task, [task]),
    release: async () => undefined,
    later: async ids => { later.push(ids) },
    running: async () => [],
    ...peerEnds(paths, task),
    job: () => ({ change: async work => work(task, [task]), later: async ids => { later.push(ids) } }),
  }
  return { paths, lead, kim, park, task, later, assign: (args: Record<string, unknown>) => assignTool(paths, host, () => {}).run(args, { task: '' }) }
}


test('assign stores one marker and the receiver\'s by-attributed brief, and two parts for one bot stay one marker', async () => {
  const o = await desk()
  expect(JSON.parse(await o.assign({ ask: '숙소', parts: [{ who: '지민', brief: '2월 2일 숙소' }, { who: '지민', brief: '2월 6일 숙소' }] })).refused).toEqual([{ who: '지민', part: '2월 6일 숙소', reason: 'has-part', owner: '지민' }])
  o.task.team!.members[0]!.state = 'done'
  await o.assign({ ask: '숙소', parts: [{ who: '지민', brief: '2월 6일 숙소' }] })
  const marker = (await readBotTranscript(o.paths, o.lead.id)).filter(turn => turn.sent)
  expect(marker).toHaveLength(1)
  expect(marker[0]!.sent).toMatchObject({ job: 't1', to: { id: o.kim.id, name: '지민' }, state: 'running' })
  expect(marker[0]!.sent!.parts).toHaveLength(2)
  const briefs = await readBotTranscript(o.paths, o.kim.id)
  expect(briefs.map(turn => [turn.role, turn.text, turn.by?.name, turn.job, turn.part])).toEqual([
    ['user', '2월 2일 숙소', '엔그램', 't1', 'm1'],
    ['user', '2월 6일 숙소', '엔그램', 't1', 'm2'],
  ])
  expect(briefs.map(turn => turn.key)).toEqual([briefKey('t1', 'm1'), briefKey('t1', 'm2')])
})

test('a hand-back ends the marker and writes nothing into the receiver\'s room, which keeps only the request, and an empty end stores nothing either', async () => {
  const o = await desk()
  await recordSent(o.paths, { from: { id: o.lead.id, name: o.lead.name }, job: 't1', to: { id: o.kim.id, name: '지민' }, parts: [{ id: 'm1', brief: '노션 조사' }], at })
  const done = { ...o.task, team: { members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '노션 조사', botId: o.kim.id, background: true, state: 'done', result: '노션이 회의록을 냈습니다.', sessionKey: 's', hiredAt: at, finishedAt: at }], hires: 1, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false } } as DelegatedTask
  await notePartEnd(o.paths, done, 'm1')
  expect((await readBotTranscript(o.paths, o.kim.id)).map(turn => [turn.role, turn.key])).toEqual([['user', briefKey('t1', 'm1')]])
  expect((await readBotTranscript(o.paths, o.kim.id)).some(turn => turn.key === backKey('t1', 'm1'))).toBe(false)
  expect(handBackText(done.team!.members[0]!)).toBe('노션이 회의록을 냈습니다.')
  expect((await readBotTranscript(o.paths, o.lead.id))[0]!.sent!.state).toBe('done')
  const empty = { ...done, team: { ...done.team!, members: [{ ...done.team!.members[0]!, id: 'm2', state: 'done', unfinished: true, result: '' }] } } as DelegatedTask
  await recordSent(o.paths, { from: { id: o.lead.id, name: o.lead.name }, job: 't2', to: { id: o.kim.id, name: '지민' }, parts: [{ id: 'm2', brief: '빈 조사' }], at })
  await notePartEnd(o.paths, { ...empty, id: 't2' }, 'm2')
  expect((await readBotTranscript(o.paths, o.kim.id)).filter(turn => turn.part === 'm2').map(turn => turn.role)).toEqual(['user'])
  expect((await readBotTranscript(o.paths, o.lead.id)).find(turn => turn.sent?.job === 't2')!.sent!.state).toBe('failed')
})

test('ask_peer and a then start use the same sent record', async () => {
  const o = await desk()
  await recordSent(o.paths, { from: { id: o.lead.id, name: '엔그램' }, job: 't9', to: { id: 'friend-abcdef01234567', name: '하늘' }, parts: [{ id: 'm1', brief: '주말 일정 물어볼게' }], at })
  const peer = await readBotTranscript(o.paths, 'friend-abcdef01234567')
  expect(peer[0]).toMatchObject({ role: 'user', by: { id: o.lead.id, name: '엔그램' }, job: 't9', part: 'm1' })
  expect((await readBotTranscript(o.paths, o.lead.id))[0]!.sent!.to).toEqual({ id: 'friend-abcdef01234567', name: '하늘' })
  await o.assign({ ask: '지민이 찾은 걸로 소개', parts: [{ who: '지민', brief: '공연 일정' }] })
  o.task.team!.members[0]!.state = 'done'
  o.task.team!.members[0]!.result = '토요일 공연'
  await o.assign({ ask: '소개 글', then: { who: '서연', brief: '공연 소개 두 줄', after: '지민' } })
  const fromKim = (await readBotTranscript(o.paths, o.kim.id)).filter(turn => turn.sent)
  expect(fromKim).toHaveLength(1)
  expect(fromKim[0]!.sent!.to!.name).toBe('서연')
  expect((await readBotTranscript(o.paths, o.park.id)).at(-1)).toMatchObject({ role: 'user', by: { name: '지민' }, text: '공연 소개 두 줄' })
})

test('a transcript written before sent fields still loads as a plain turn', async () => {
  const paths = await initVault(await tmpVaultRoot('sent-old'), { git: false })
  const bot = await createBot(paths, { name: '옛봇' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '예전 질문', at })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: '예전 답', at })
  expect(await readBotTranscript(paths, bot.id)).toEqual([
    { id: expect.any(String), role: 'user', text: '예전 질문', at },
    { id: expect.any(String), role: 'assistant', text: '예전 답', at },
  ])
})

test('unnamed helpers share one marker and have no room', async () => {
  const o = await desk()
  await o.assign({ ask: '잡일', parts: [{ brief: '하나 찾아' }, { brief: '둘 찾아' }] })
  const marker = (await readBotTranscript(o.paths, o.lead.id)).filter(turn => turn.sent)
  expect(marker).toHaveLength(1)
  expect(marker[0]!.sent).toMatchObject({ helpers: 2, state: 'running' })
  expect(marker[0]!.sent!.to).toBeUndefined()
  expect(marker[0]!.sent!.parts).toHaveLength(2)
})

test('a request another bot left is marked on the row as a request and is not unread', () => {
  const turns = [{ role: 'user' as const, text: '하카타역 근처 숙소 후보를 찾아줘', at, by: { id: 'lead', name: 'Openus' } }]
  const row = listRows({ bots: [{ id: 'scout', name: '숙소조사', createdAt: at, turns }], friends: [], circle: [], working: ['scout'], seen: {}, since: '2026-12-01T00:00:00.000Z' }).people[0]!.rows[0]!
  expect(row).toMatchObject({ from: 'Openus', request: true, working: true, mine: false, unread: 0 })
})

test('a hand-back with fewer items than wanted, or one that says it is not complete, never marks the sender\'s marker done', async () => {
  const o = await desk()
  const member = (id: string, handBack: NonNullable<TeamMember['handBack']>, want?: number): TeamMember => ({ id, parentId: null, depth: 1, role: '지민', brief: '찻집 세 곳', botId: o.kim.id, background: true, state: 'done', handBack, result: handBack.items.map(item => item.text).join('\n'), ...(want ? { want } : {}), sessionKey: id, hiredAt: at, finishedAt: at })
  const ended = async (job: string, m: TeamMember) => {
    await recordSent(o.paths, { from: { id: o.lead.id, name: o.lead.name }, job, to: { id: o.kim.id, name: '지민' }, parts: [{ id: m.id, brief: m.brief }], at })
    await notePartEnd(o.paths, { ...o.task, id: job, team: { members: [m], hires: 1, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false } }, m.id)
    return (await readBotTranscript(o.paths, o.lead.id)).find(turn => turn.sent?.job === job)!.sent!.state
  }
  const one = { text: '연남동 찻집', sources: ['https://example.com/tea'] }
  expect(await ended('short', member('m1', { items: [one], status: 'done' }, 3))).toBe('partial')
  expect(await ended('said', member('m2', { items: [one], status: 'partial' }))).toBe('partial')
  expect(await ended('none', member('m3', { items: [], status: 'nothing' }))).toBe('partial')
  expect(await ended('full', member('m4', { items: [one, { ...one, text: '망원동 찻집' }], status: 'done' }, 2))).toBe('done')
})

test('a part handed over from an earlier job ends on the giver\'s marker even when this job reuses the part id', async () => {
  const o = await desk()
  await recordSent(o.paths, { from: { id: o.kim.id, name: '지민' }, job: 't5', to: { id: o.park.id, name: '서연' }, parts: [{ id: 'm2', brief: '도서관 안내 두 줄' }], at })
  const members = [
    { id: 'm1', parentId: null, depth: 1, role: '엔그램', brief: '전시 일정', botId: o.lead.id, background: true, state: 'working', sessionKey: 'a', hiredAt: at },
    { id: 'm2', parentId: null, depth: 1, role: '서연', brief: '도서관 안내 두 줄', botId: o.park.id, givenBy: { task: 't4', part: 'm1', botId: o.kim.id }, background: true, state: 'done', result: '도서관은 9시에 열어요.', sessionKey: 'b', hiredAt: at, finishedAt: at },
  ] as TeamMember[]
  await notePartEnd(o.paths, { ...o.task, id: 't5', team: { members, hires: 2, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false } } as DelegatedTask, 'm2')
  expect((await readBotTranscript(o.paths, o.kim.id)).find(turn => turn.sent)!.sent!.state).toBe('done')
  expect((await readBotTranscript(o.paths, o.lead.id)).filter(turn => turn.sent)).toEqual([])
})

test('a part that handed back keeps its words for the item whatever they begin with, never writes them into the receiving room, and a part that ended without one has none, from its recorded end alone', async () => {
  const o = await desk()
  const brief = 'List the deploys that failed this week'
  const task = { ...o.task, team: { members: [], hires: 0, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false } } as DelegatedTask
  const m = memberLifecycle.create(task, null, { role: '지민', brief, botId: o.kim.id, background: true }, at)
  memberLifecycle.start(m)
  await recordSent(o.paths, { from: { id: o.lead.id, name: o.lead.name }, job: 't1', to: { id: o.kim.id, name: '지민' }, parts: [{ id: m.id, brief }], at })
  const words = 'Failed: the billing rollout on Dec 9, rolled back within ten minutes'
  const out = JSON.parse(await handBackTool(m, () => 1000, back => memberLifecycle.finish(m, { answer: '', handBack: back }, at)).run({ items: [{ text: words, sources: ['https://status.example/billing'] }], status: 'done' }, { task: '' }))
  expect(out.accepted).toBe(true)
  await notePartEnd(o.paths, task, m.id)
  expect((await readBotTranscript(o.paths, o.kim.id)).map(turn => [turn.role, turn.text])).toEqual([['user', brief]])
  expect((await readBotTranscript(o.paths, o.lead.id)).find(turn => turn.sent)!.sent!.state).toBe('done')
  releaseMember(m, at)
  expect(handBackText(m)).toBe(words)
  const lost = { ...m, id: 'm9', handBack: undefined, state: 'failed', ended: 'stopped', result: 'the lead stopped before it handed back' } as TeamMember
  expect(handBackText(lost)).toBe('')
  releaseMember(lost, at)
  expect(handBackText(lost)).toBe('')
})

test('a friend\'s bot\'s answer to my bot ends the item and is never copied into my room for that bot, which keeps only the question', async () => {
  const o = await desk()
  const room = 'friend-abcdef01234567-b1'
  await recordSent(o.paths, { from: { id: o.lead.id, name: o.lead.name }, job: 't1', to: { id: room, name: '별이' }, parts: [{ id: 'm1', brief: '다음 주 회의실 비어?' }], at })
  const done = { ...o.task, team: { members: [{ id: 'm1', parentId: null, depth: 1, role: '별이', brief: '다음 주 회의실 비어?', friend: 'abcdef01234567', friendBot: 'b1', background: true, state: 'done', result: '수요일 오후가 비어요.', sessionKey: 's', hiredAt: at, finishedAt: at }], hires: 1, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false } } as DelegatedTask
  await notePartEnd(o.paths, done, 'm1')
  expect((await readBotTranscript(o.paths, room)).map(turn => [turn.role, turn.text, turn.key])).toEqual([['user', '다음 주 회의실 비어?', briefKey('t1', 'm1')]])
  expect((await readBotTranscript(o.paths, o.lead.id))[0]!.sent).toMatchObject({ to: { id: room, name: '별이' }, state: 'done' })
})
