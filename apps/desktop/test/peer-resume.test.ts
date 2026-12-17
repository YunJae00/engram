import { readFile, writeFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { claimNext, inboxFile, listTasks, openItems, peerItemId, replyItemId, sendPeer, updateTask, type DelegatedTask } from 'core'
import { handedBack, peerDesk, said, type Script, type Step } from './peer-desk.js'

const part = (who: string, brief: string) => ({ who, brief })
const never = (step: Step): Promise<never> => new Promise((_, stop) => step.stopped.addEventListener('abort', () => stop(new Error('aborted'))))
const parts = (task: DelegatedTask | undefined) => (task?.team?.members ?? []).map(m => `${m.role}:${m.state}${m.ended ? `/${m.ended}` : ''}`)
const lead = (names: string[], reportSays = '다 모았어요.'): Script => async step => {
  if (step.extra?.report) return said(reportSays)
  if (step.extra?.peer) return handedBack(`${step.bot} 답`)
  await step.use('assign', { ask: '나눠서', parts: names.map(name => part(name, `${name} 몫`)) })
  return said('나눠 맡겼어요.')
}
const items = async (desk: Awaited<ReturnType<typeof peerDesk>>, name: string) => (await openItems(desk.paths, desk.bots[name]!.id)).map(item => `${item.kind}:${item.state}`)

it('a request claimed when the app quit, before its work began, goes back in line and runs once', async () => {
  const first = await peerDesk(['미르', '하람'], async step => step.extra?.peer ? never(step) : lead(['하람'])(step))
  await first.chat('미르', '하람한테 맡겨 줘')
  await vi.waitFor(() => expect(first.turns.filter(turn => turn.peer)).toHaveLength(1))
  expect(await items(first, '하람')).toEqual(['bot:claimed'])
  const second = await peerDesk([], lead(['하람']), first.paths)
  await second.tasks.resume(() => second.team.resume())
  await second.idle()
  expect(second.turns.map(turn => `${turn.bot}${turn.peer ? ':request' : turn.report ? ':result' : ''}`)).toEqual(['하람:request', '미르:result'])
  expect((await second.room('미르')).filter(line => line === '다 모았어요.')).toHaveLength(1)
  expect((await second.room('하람')).filter(line => line.startsWith('미르>'))).toHaveLength(1)
})

it('a hand-back written before the app quit, with its reply not yet sent home, is sent on the next launch and told once', async () => {
  let hold = true
  const first = await peerDesk(['미르', '하람'], async step => step.bot === '미르' && !step.extra?.report && step.nth > 1 && hold ? never(step) : lead(['하람'])(step))
  await first.chat('미르', '하람한테 맡겨 줘')
  void first.chat('미르', '그리고 하나 더')
  await vi.waitFor(async () => expect(await items(first, '미르')).toEqual(['user:claimed', 'bot_reply:queued']))
  const file = inboxFile(first.paths, first.bots['미르']!.id), stored = JSON.parse(await readFile(file, 'utf8')) as { items: { kind: string }[] }
  await writeFile(file, JSON.stringify({ items: stored.items.filter(item => item.kind !== 'bot_reply' && item.kind !== 'user') }))
  hold = false
  const second = await peerDesk([], async step => step.extra?.quiet && !step.extra.report ? said('이어서 볼게요.') : lead(['하람'])(step), first.paths)
  await second.tasks.resume(() => second.team.resume())
  await second.idle()
  expect(second.turns.filter(turn => turn.report)).toHaveLength(1)
  expect((await second.room('미르')).filter(line => line === '다 모았어요.')).toHaveLength(1)
  expect(second.turns.filter(turn => turn.peer)).toEqual([])
  await second.tasks.resume(() => second.team.resume())
  await second.idle()
  expect(second.turns.filter(turn => turn.report)).toHaveLength(1)
})

it('a reply claimed when the app quit, after its hand-back had landed and before the result was written, gives one result on the next launch', async () => {
  const first = await peerDesk(['미르', '하람'], async step => step.extra?.peer ? never(step) : lead(['하람'])(step))
  await first.chat('미르', '하람한테 맡겨 줘')
  await vi.waitFor(() => expect(first.turns.filter(turn => turn.peer)).toHaveLength(1))
  const job = (await first.jobs('미르'))[0]!, mine = first.bots['미르']!.id, theirs = first.bots['하람']!.id
  await updateTask(first.paths, job.id, task => { Object.assign(task.team!.members[0]!, { state: 'done', result: '하람 답', finishedAt: new Date().toISOString() }) })
  await writeFile(inboxFile(first.paths, theirs), JSON.stringify({ items: [] }))
  await writeFile(inboxFile(first.paths, mine), JSON.stringify({ items: [{ id: replyItemId(job.id, 'm1'), botId: mine, kind: 'bot_reply', state: 'claimed', text: '', createdAt: new Date().toISOString(), attempts: 1, replyTo: { botId: mine, job: job.id, part: 'm1' }, reply: { state: 'done' } }] }))
  for (const task of await first.jobs('하람')) await updateTask(first.paths, task.id, t => { t.state = 'stopped' })
  const second = await peerDesk([], lead(['하람']), first.paths)
  await second.tasks.resume(() => second.team.resume())
  await second.idle()
  expect(second.turns.map(turn => `${turn.bot}${turn.report ? ':result' : ''}`)).toEqual(['미르:result'])
  expect((await second.room('미르')).filter(line => line === '다 모았어요.')).toHaveLength(1)
  expect((await second.jobs('미르'))[0]).toMatchObject({ state: 'done' })
})

it('after a restart with a request, a reply and a message of the person in one inbox, the person\'s message runs first', async () => {
  const first = await peerDesk(['미르', '하람', '도경'], async step => step.extra?.peer && step.bot === '하람' ? never(step) : lead(['하람'])(step))
  await first.chat('미르', '하람한테 맡겨 줘')
  const job = (await first.jobs('미르'))[0]!, mine = first.bots['미르']!.id
  await sendPeer(first.paths, { task: { id: 'j-else', botId: first.bots['도경']!.id }, part: { id: 'm1', brief: '도경이 미르한테 맡긴 일' }, from: { id: first.bots['도경']!.id, name: '도경' }, to: { id: mine, name: '미르' } })
  const stored = JSON.parse(await readFile(inboxFile(first.paths, mine), 'utf8')) as { items: Record<string, unknown>[] }
  const at = (seconds: number) => new Date(Date.parse(job.createdAt) + seconds * 1000).toISOString()
  stored.items.push({ id: replyItemId(job.id, 'm1'), botId: mine, kind: 'bot_reply', state: 'queued', text: '', createdAt: at(1), attempts: 0, replyTo: { botId: mine, job: job.id, part: 'm1' }, reply: { state: 'failed' } }, { id: 'i-person', botId: mine, kind: 'user', state: 'queued', text: '내 말부터 들어 줘', createdAt: at(2), attempts: 0 })
  await writeFile(inboxFile(first.paths, mine), JSON.stringify(stored))
  const order: string[] = []
  const second = await peerDesk([], async step => { if (step.bot === '하람') return never(step); order.push(step.extra?.report ? 'result' : step.extra?.peer ? 'request' : step.request.message); return step.extra?.peer ? handedBack('미르가 한 일') : said(step.extra?.report ? '하람 쪽은 못 끝냈어요.' : '네, 들었어요.') }, first.paths)
  await second.tasks.resume(() => second.team.resume())
  await vi.waitFor(() => expect(order).toEqual(['내 말부터 들어 줘', 'result', 'request']), { timeout: 4_000 })
  expect((await second.jobs('미르')).find(task => task.id === job.id)!.team!.members[0]).toMatchObject({ ended: 'error' })
})

it('a stop in the room that started a chain drops the requests still waiting, stops the receiver that is working, and leaves other work in their inboxes', async () => {
  let free = (): void => undefined
  const desk = await peerDesk(['미르', '하람', '도경', '은솔'], async step => {
    if (step.extra?.report) return said('결과')
    if (step.extra?.peer) return never(step)
    if (step.bot === '도경') { await new Promise<void>(open => { free = open }); return said('도경 하던 일 끝') }
    if (step.bot === '은솔' || step.request.scheduled) return said('은솔 답')
    await step.use('assign', { ask: '셋', parts: ['하람', '도경', '은솔'].map(name => part(name, `${name} 몫`)) })
    return said('셋한테 맡겼어요.')
  })
  void desk.chat('도경', '도경 하던 일')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['도경']))
  await claimNext(desk.paths, 'nobody')
  await desk.chat('미르', '셋한테 나눠 줘')
  await vi.waitFor(() => expect(desk.turns.filter(turn => turn.peer).map(turn => turn.bot).sort()).toEqual(['은솔', '하람']))
  await desk.tasks.accept({ engineId: '', botId: desk.bots['은솔']!.id, channel: `bot-${desk.bots['은솔']!.id}`, message: '은솔 예약 일', history: [], scheduled: true }, 'scheduled', { id: 'scheduled:later' })
  expect(await items(desk, '도경')).toEqual(['user:claimed', 'bot:queued'])
  await desk.stop('미르')
  expect(await items(desk, '도경')).toEqual(['user:claimed'])
  expect((await desk.jobs('미르'))[0]).toMatchObject({ state: 'stopped' })
  expect(parts((await desk.jobs('미르'))[0])).toEqual(['하람:released/stopped', '도경:released/stopped', '은솔:released/stopped'])
  expect((await desk.room('미르')).filter(line => line.startsWith('→'))).toEqual(['→하람:stopped', '→도경:stopped', '→은솔:stopped'])
  await vi.waitFor(async () => expect((await desk.jobs('하람')).map(task => task.state)).toEqual(['stopped']))
  free()
  await desk.idle()
  expect(desk.turns.filter(turn => turn.report)).toEqual([])
  expect(desk.turns.map(turn => turn.message)).toContain('은솔 예약 일')
  expect((await desk.room('도경')).filter(line => !line.startsWith('미르>'))).toEqual(['나>도경 하던 일', '도경 하던 일 끝'])
  expect(desk.turns.filter(turn => turn.peer && turn.bot === '도경')).toEqual([])
  expect((await listTasks(desk.paths)).filter(task => task.state === 'failed')).toEqual([])
})

it('a stop in the receiver\'s own room stops only its work: the sender hears stopped for that part and the rest of its job goes on to one result', async () => {
  let release = (): void => undefined
  const desk = await peerDesk(['미르', '하람', '도경'], async step => {
    if (step.extra?.report) return said('도경은 찾았고 하람 쪽은 멈췄어요.')
    if (step.extra?.peer) { if (step.bot === '하람') return never(step); await new Promise<void>(open => { release = open }); return handedBack('도경 답') }
    await step.use('assign', { ask: '둘', parts: [part('하람', '하람 몫'), part('도경', '도경 몫')] })
    return said('둘한테 맡겼어요.')
  })
  await desk.chat('미르', '둘한테 나눠 줘')
  await vi.waitFor(() => expect(desk.turns.filter(turn => turn.peer)).toHaveLength(2))
  await desk.stop('하람')
  await vi.waitFor(async () => expect(parts((await desk.jobs('미르'))[0])).toEqual(['하람:failed/stopped', '도경:working']))
  await vi.waitFor(async () => expect((await desk.room('미르')).filter(line => line.startsWith('→'))).toEqual(['→하람:stopped', '→도경:running']))
  expect(desk.turns.filter(turn => turn.report)).toEqual([])
  release()
  await desk.idle()
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
  expect((await desk.room('미르')).at(-1)).toBe('도경은 찾았고 하람 쪽은 멈췄어요.')
  expect((await desk.jobs('미르'))[0]).toMatchObject({ state: 'done' })
})

it('a receiver that asks the person shows as waiting at the sender, raises its card in its own room, and goes on when the person approves', async () => {
  const desk = await peerDesk(['미르', '하람'], async step => {
    if (step.extra?.report) return said('하람이 보냈어요.')
    if (step.bot === '미르') { await step.use('assign', { ask: '보내기', parts: [part('하람', '견적서 보내기')] }); return said('하람한테 맡겼어요.') }
    const ask = desk.tasks.askFor(`bot-${desk.bots['하람']!.id}`, async () => 'approve', 0)
    expect(ask).toBeTypeOf('function')
    const answer = await ask!({ words: '견적서 보내기', url: 'https://mail.example/send' })
    return answer === 'approve' ? handedBack('보냈어요') : { answer: '', asked: false, unfinished: true, steps: 0 }
  })
  await desk.chat('미르', '하람한테 견적서 보내라고 해 줘')
  await vi.waitFor(async () => expect((await desk.jobs('하람'))[0]?.approvals).toHaveLength(1))
  await vi.waitFor(async () => expect(parts((await desk.jobs('미르'))[0])).toEqual(['하람:waiting']))
  expect(await desk.room('미르')).toContain('→하람:waiting')
  expect((await desk.jobs('미르'))[0]!.approvals).toEqual([])
  expect(await items(desk, '하람')).toEqual(['bot:waiting'])
  expect(await desk.room('하람')).toEqual(['미르>견적서 보내기', 'card:견적서 보내기:open'])
  const theirs = (await desk.jobs('하람'))[0]!
  await desk.call('tasks:decide', theirs.id, theirs.approvals[0]!.id, 'approve')
  await desk.idle()
  expect(await desk.room('하람')).toEqual(['미르>견적서 보내기', 'card:견적서 보내기:approved'])
  expect((await desk.room('미르')).at(-1)).toBe('하람이 보냈어요.')
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
  expect(peerItemId(theirs.from!.job, 'm1')).toBe(theirs.inbox)
})

it('the person writing in a room whose bot works another bot\'s request is answered next, before a schedule that was already waiting', async () => {
  let free = (): void => undefined
  const order: string[] = []
  const desk = await peerDesk(['미르', '하람'], async step => {
    if (step.extra?.report) return said('결과')
    if (step.extra?.peer) { await new Promise<void>(open => { free = open }); return handedBack('하람 답') }
    if (step.bot === '하람') { order.push(step.request.message); return said('네') }
    await step.use('assign', { ask: '하나', parts: [part('하람', '하람 몫')] })
    return said('맡겼어요.')
  })
  await desk.chat('미르', '하람한테 맡겨 줘')
  await vi.waitFor(() => expect(desk.turns.filter(turn => turn.peer)).toHaveLength(1))
  const theirs = desk.bots['하람']!.id
  await desk.tasks.accept({ engineId: '', botId: theirs, channel: `bot-${theirs}`, message: '아침 예약 일', history: [], scheduled: true }, 'scheduled', { id: 'scheduled:morning' })
  await expect(desk.chat('하람', '잠깐, 이것부터 봐 줘')).resolves.toEqual({ queued: true })
  free()
  await desk.idle()
  expect(order).toEqual(['잠깐, 이것부터 봐 줘', '아침 예약 일'])
})
