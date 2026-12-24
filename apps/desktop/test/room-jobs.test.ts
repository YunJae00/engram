import { expect, test } from 'vitest'
import { createBot, readBotTranscript, updateBot } from '../../../packages/core/src/bots.js'
import { createTask, listTasks, UNNAMED, updateTask } from '../../../packages/core/src/delegated-tasks.js'
import { initVault } from '../../../packages/core/src/vault.js'
import type { OutboxEntry } from '../../../packages/core/src/friend-exchange.js'
import { livePartRooms, roomJobs } from '../src/main/room-jobs.js'
import { endPartStep, notePartStep } from '../src/main/turn-state.js'
import { botState } from '../src/shared/bot-state.js'
import { readList, roomSeen } from '../src/main/rooms.js'
import { roomOf } from '../src/main/friends.js'
import { tmpVaultRoot } from '../../../packages/core/test/helpers.js'

test('room jobs follow the ledger with each part\'s brief and hand-back, and a bot with a live part is working until it ends', async () => {
  const paths = await initVault(await tmpVaultRoot('room-jobs'), { git: false })
  const lead = await updateBot(paths, (await createBot(paths, { name: 'Openus' })).id, { primary: true })
  const scout = await updateBot(paths, (await createBot(paths, { name: '숙소조사' })).id, { label: '숙소 담당' })
  const task = await createTask(paths, '숙소 조사', lead.id)
  await updateTask(paths, task.id, one => {
    one.state = 'running'
    one.team = { members: [
      { id: 'm1', parentId: null, depth: 1, role: '숙소조사', brief: '하카타 숙소', botId: scout.id, background: true, state: 'working', sessionKey: 's1', hiredAt: task.createdAt },
      { id: 'm2', parentId: null, depth: 1, role: '숙소조사', brief: '둘째', botId: scout.id, background: true, state: 'waiting', sessionKey: 's2', hiredAt: task.createdAt },
    ], hires: 2, maxHires: 6, maxDepth: 2, big: false }
  })
  const live = await listTasks(paths)
  expect(roomJobs(live, lead.id)).toEqual({ jobs: [{ id: task.id, parts: [
    { id: 'm1', receiver: { id: scout.id, name: '숙소조사' }, brief: '하카타 숙소', state: 'running' },
    { id: 'm2', receiver: { id: scout.id, name: '숙소조사' }, brief: '둘째', state: 'waiting' },
  ] }] })
  expect(livePartRooms(live)).toEqual([scout.id])
  const seen = roomSeen()
  const working = await readList(paths, [], [], livePartRooms(live), seen, () => 0)
  expect(working.people[0]!.rows.find(row => row.room === scout.id)).toMatchObject({ working: true })
  await updateTask(paths, task.id, one => { for (const member of one.team?.members ?? []) member.state = 'done' })
  const ended = await listTasks(paths)
  expect(roomJobs(ended, lead.id).jobs[0]!.parts.map(part => part.state)).toEqual(['failed', 'failed'])
  expect(livePartRooms(ended)).toEqual([])
  const rest = await readList(paths, [], [], livePartRooms(ended), seen, () => 0)
  expect(rest.people[0]!.rows.find(row => row.room === scout.id)?.working).toBe(false)
  await updateTask(paths, task.id, one => { const member = one.team!.members[0]!; member.state = 'done'; member.result = '찾았어요' })
  expect(roomJobs(await listTasks(paths), scout.id).jobs[0]!.parts[0]).toMatchObject({ state: 'done', result: '찾았어요' })
  expect(await readBotTranscript(paths, scout.id)).toEqual([])
})

test('a part handed over from an earlier job shows in the giver\'s room even when this job reuses the part id', async () => {
  const paths = await initVault(await tmpVaultRoot('room-jobs-given'), { git: false })
  const lead = await updateBot(paths, (await createBot(paths, { name: 'Openus' })).id, { primary: true })
  const giver = await createBot(paths, { name: '하루' })
  const taker = await createBot(paths, { name: '나래' })
  const task = await createTask(paths, '전시 안내', lead.id)
  await updateTask(paths, task.id, one => {
    one.state = 'running'
    one.team = { members: [
      { id: 'm1', parentId: null, depth: 1, role: 'Openus', brief: '전시 일정', botId: lead.id, background: true, state: 'working', sessionKey: 's1', hiredAt: task.createdAt },
      { id: 'm2', parentId: null, depth: 1, role: '나래', brief: '전시 안내 두 줄', botId: taker.id, givenBy: { task: 'earlier', part: 'm1', botId: giver.id }, background: true, state: 'working', sessionKey: 's2', hiredAt: task.createdAt },
    ], hires: 2, maxHires: 6, maxDepth: 2, big: false }
  })
  expect(roomJobs(await listTasks(paths), giver.id).jobs.map(job => job.id)).toEqual([task.id])
})

test('a part one bot asked of another lists in the asker\'s room, and a friend\'s part names the same room the friend list opens', async () => {
  const paths = await initVault(await tmpVaultRoot('room-jobs-asked'), { git: false })
  const lead = await updateBot(paths, (await createBot(paths, { name: 'Openus' })).id, { primary: true })
  const asker = await createBot(paths, { name: '보람' })
  const helper = await createBot(paths, { name: '단비' })
  const task = await createTask(paths, '도서관 휴관일', lead.id)
  await updateTask(paths, task.id, one => {
    one.state = 'running'
    one.team = { members: [
      { id: 'm1', parentId: null, depth: 1, role: '단비', brief: '휴관일 확인', botId: helper.id, askedBy: asker.id, background: true, state: 'working', sessionKey: 's1', hiredAt: task.createdAt },
      { id: 'm2', parentId: null, depth: 1, role: '모래', brief: '열람실 시간', friend: 'f0123456789abcdef-long', friendBot: 'b7', background: true, state: 'working', sessionKey: 's2', hiredAt: task.createdAt },
    ], hires: 2, maxHires: 6, maxDepth: 2, big: false }
  })
  const live = await listTasks(paths)
  expect(roomJobs(live, asker.id).jobs.map(job => job.id)).toEqual([task.id])
  const friendRoomId = roomOf({ id: 'f0123456789abcdef-long' }, { id: 'b7', lead: false })
  expect(roomJobs(live, friendRoomId).jobs[0]!.parts.find(part => part.id === 'm2')).toMatchObject({ receiver: { id: friendRoomId }, state: 'running' })
  expect(livePartRooms(live)).toEqual([helper.id, friendRoomId])
})

test('in the room that handed work over, a part that came back reads its own state on its row at once, before the one result is told there', async () => {
  const paths = await initVault(await tmpVaultRoot('room-jobs-owed'), { git: false })
  const asker = await createBot(paths, { name: '하루' })
  const doer = await createBot(paths, { name: '나래' })
  const task = await createTask(paths, '부산 KTX 첫차 시간', asker.id)
  await updateTask(paths, task.id, one => {
    one.state = 'running'
    one.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '나래', brief: '부산 KTX 첫차', botId: doer.id, background: true, state: 'done', handBack: { items: [{ text: '05:13 출발', sources: ['https://www.letskorail.com'] }], status: 'partial' }, sessionKey: 's1', hiredAt: task.createdAt }], hires: 1, maxHires: 6, maxDepth: 2, big: false }
  })
  const state = async (room: string) => roomJobs(await listTasks(paths), room).jobs[0]!.parts[0]!.state
  expect(await state(asker.id)).toBe('partial')
  expect(await state(doer.id)).toBe('partial')
  await updateTask(paths, task.id, one => { one.team!.members[0]!.told = true })
  expect(await state(asker.id)).toBe('partial')
  await updateTask(paths, task.id, one => { one.team!.members[0]!.told = undefined; one.state = 'stopped' })
  expect(await state(asker.id)).toBe('partial')
})

test('a part my bot asked of a friend\'s bot carries that friend\'s name as owner and a state read from its outbox entry, never the answer as its state, and a stopped one keeps the plain stopped state', async () => {
  const paths = await initVault(await tmpVaultRoot('room-jobs-friend'), { git: false })
  const lead = await updateBot(paths, (await createBot(paths, { name: 'Openus' })).id, { primary: true })
  const task = await createTask(paths, '공방 예약', lead.id)
  const member = (id: string, state: 'working' | 'done' | 'failed') => ({ id, parentId: null, depth: 1, role: '모래', brief: `질문 ${id}`, friend: 'f1', friendBot: 'b7', background: true as const, state, ...state === 'failed' ? { ended: 'stopped' as const } : state === 'done' ? { result: '토요일 열 시에 돼요.' } : {}, sessionKey: id, hiredAt: task.createdAt })
  await updateTask(paths, task.id, one => {
    one.state = 'running'
    one.team = { members: ['m1', 'm2', 'm3', 'm4'].map(id => member(id, 'working')).concat(member('m5', 'done'), member('m6', 'failed')), hires: 6, maxHires: 6, maxDepth: 2, big: false }
  })
  const entry = (part: string, state: OutboxEntry['state'], more: Partial<OutboxEntry> = {}): OutboxEntry => ({ id: part, friend: 'f1', text: '', from: 'bot', thread: lead.id, job: task.id, part, at: task.createdAt, state, ...more })
  const asks = (first: Partial<OutboxEntry>) => ({ outbox: [entry('m1', 'queued', first), entry('m2', 'sent'), entry('m3', 'sent', { owner: true }), entry('m4', 'undelivered'), entry('m6', 'sent')], friends: [{ id: 'f1', name: '해든', owner: ' 해든 ' }] })
  const seen = async (first: Partial<OutboxEntry>) => roomJobs(await listTasks(paths), lead.id, asks(first)).jobs[0]!.parts.map(part => [part.id, part.owner, part.asked ?? part.state])
  expect(await seen({})).toEqual([['m1', '해든', 'sending'], ['m2', '해든', 'answering'], ['m3', '해든', 'owner'], ['m4', '해든', 'undelivered'], ['m5', '해든', 'answered'], ['m6', '해든', 'stopped']])
  expect((await seen({ away: true }))[0]).toEqual(['m1', '해든', 'away'])
})

test('a bot\'s own part marks only the room it was asked in as working, with the step it is on, until its result is told', async () => {
  const paths = await initVault(await tmpVaultRoot('room-jobs-own'), { git: false })
  const maker = await createBot(paths, { name: '새순' })
  const task = await createTask(paths, '물주기 표', maker.id)
  await updateTask(paths, task.id, one => {
    one.state = 'waiting'; one.awaitingEmployees = true
    one.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: UNNAMED, brief: '물주기 표', own: true, make: true, background: true, state: 'working', sessionKey: 's1', hiredAt: task.createdAt }], hires: 1, maxHires: 6, maxDepth: 2, big: false }
  })
  notePartStep(`${task.id}/m1`, 'file_create_copy: 물주기.csv')
  const part = { id: 'm1', brief: '물주기 표', state: 'running' }
  const live = await listTasks(paths), seen = roomSeen()
  expect(roomJobs(live, maker.id).jobs[0]!.parts).toEqual([{ ...part, own: true, receiver: { id: maker.id, name: '' }, step: 'file_create_copy: 물주기.csv' }])
  expect(livePartRooms(live)).toEqual([maker.id])
  const row = (await readList(paths, [], [], livePartRooms(live), seen, () => 0)).people[0]!.rows.find(one => one.room === maker.id)!
  expect(botState(row)).toBe('working')
  await updateTask(paths, task.id, one => { one.room = 'grp-garden' })
  const grouped = await listTasks(paths)
  expect(roomJobs(grouped, 'grp-garden').jobs[0]!.parts[0]).toMatchObject({ own: true, receiver: { id: maker.id } })
  expect(roomJobs(grouped, maker.id).jobs[0]!.parts).toEqual([{ ...part, step: 'file_create_copy: 물주기.csv' }])
  expect(livePartRooms(grouped)).toEqual(['grp-garden'])
  endPartStep(`${task.id}/m1`)
  await updateTask(paths, task.id, one => { delete one.room; Object.assign(one.team!.members[0]!, { state: 'done', result: '만들었어요' }) })
  expect(roomJobs(await listTasks(paths), maker.id).jobs[0]!.parts[0]).toMatchObject({ state: 'running', own: true })
  await updateTask(paths, task.id, one => { one.team!.members[0]!.told = true })
  expect(roomJobs(await listTasks(paths), maker.id).jobs[0]!.parts[0]).toMatchObject({ state: 'done' })
})
