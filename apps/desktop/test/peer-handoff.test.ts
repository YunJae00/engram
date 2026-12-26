import { expect, it, vi } from 'vitest'
import { claimNext, enqueue, listTasks, memberTask, openItems, peerItemId, readLinks, type DelegatedTask } from 'core'
import { updateBot } from 'core/src/bots'
import { handedBack, peerDesk, said, type Step } from './peer-desk.js'
import { countedCourier, pageDown } from '../src/main/page-reads.js'
import { notePartStep } from '../src/main/turn-state.js'
import { roomJobs } from '../src/main/room-jobs.js'

const part = (who: string, brief: string) => ({ who, brief })
const states = (task: DelegatedTask | undefined) => (task?.team?.members ?? []).map(m => `${m.role}:${m.state}${m.ended ? `/${m.ended}` : ''}`)

it('one bot hands work to three bots at once: all three are delivered, none is marked failed, and their three results come back to its room as one result', async () => {
  const gates: (() => void)[] = [], started: string[] = []
  const desk = await peerDesk(['미르', '하람', '도경', '은솔'], async step => {
    if (step.extra?.report) return said('하람, 도경, 은솔이 기차표를 다 찾아왔어요.')
    if (step.extra?.peer) { started.push(step.bot); await new Promise<void>(open => gates.push(open)); return handedBack(`${step.bot} 기차표 ${step.extra.peer.part.brief}`) }
    const out = await step.use('assign', { ask: '세 도시 기차표', parts: [part('하람', '강릉 가는 기차표'), part('도경', '여수 가는 기차표'), part('은솔', '경주 가는 기차표')] })
    expect(out['refused']).toBeUndefined()
    expect((out['started'] as { who: string }[]).map(one => one.who)).toEqual(['하람', '도경', '은솔'])
    return said('하람, 도경, 은솔한테 나눠 맡겼어요.')
  })
  await desk.chat('미르', '강릉 여수 경주 기차표를 셋이 하나씩 맡아 줘')
  await vi.waitFor(() => expect(started.sort()).toEqual(['도경', '은솔', '하람']))
  const job = (await desk.jobs('미르'))[0]!
  expect(states(job)).toEqual(['하람:working', '도경:working', '은솔:working'])
  expect(job).toMatchObject({ state: 'waiting', awaitingEmployees: true })
  expect(job.team!.members.every(m => m.sessionKey === '' && !!m.peer)).toBe(true)
  expect((await desk.room('미르')).filter(line => line.startsWith('→'))).toEqual(['→하람:running', '→도경:running', '→은솔:running'])
  expect(desk.turns.filter(turn => turn.report)).toEqual([])
  gates.shift()!()
  await vi.waitFor(async () => expect(states((await desk.jobs('미르'))[0])).toContain('하람:done'))
  expect(desk.turns.filter(turn => turn.report)).toEqual([])
  for (const open of gates.splice(0)) open()
  await desk.idle()
  expect((await desk.jobs('미르'))[0]!.team!.members.map(m => [m.role, m.ended, m.result])).toEqual([['하람', undefined, '하람 기차표 강릉 가는 기차표'], ['도경', undefined, '도경 기차표 여수 가는 기차표'], ['은솔', undefined, '은솔 기차표 경주 가는 기차표']])
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
  expect(await desk.room('미르')).toEqual(['나>강릉 여수 경주 기차표를 셋이 하나씩 맡아 줘', '→하람:done', '→도경:done', '→은솔:done', '하람, 도경, 은솔한테 나눠 맡겼어요.', '하람, 도경, 은솔이 기차표를 다 찾아왔어요.'])
  expect(await desk.room('도경')).toEqual(['미르>여수 가는 기차표'])
  expect((await desk.jobs('미르'))[0]).toMatchObject({ state: 'done', result: '하람, 도경, 은솔이 기차표를 다 찾아왔어요.' })
  expect((await readLinks(desk.paths)).log.filter(one => one.outcome === 'delivered')).toHaveLength(3)
})

it('a receiver that is busy takes the request in its inbox: the marker waits its turn, the request runs by itself afterwards, the answer comes home, and the receiver\'s room keeps only the request', async () => {
  let free = (): void => undefined
  const desk = await peerDesk(['미르', '하람'], async step => {
    if (step.extra?.report) return said('하람이 찾아왔어요.')
    if (step.extra?.peer) return handedBack('세탁소는 9시에 열어요')
    if (step.bot === '하람') { await new Promise<void>(open => { free = open }); return said('점심은 국수 어때요.') }
    await step.use('assign', { ask: '세탁소', parts: [part('하람', '동네 세탁소 여는 시간')] })
    return said('하람한테 맡겼어요.')
  })
  void desk.chat('하람', '점심 뭐 먹지')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['하람']))
  await desk.chat('미르', '세탁소 몇 시에 여는지 하람한테 물어봐 줘')
  await vi.waitFor(async () => expect(await desk.room('미르')).toContain('→하람:queued'))
  expect(states((await desk.jobs('미르'))[0])).toEqual(['하람:hired'])
  expect((await openItems(desk.paths, desk.bots['하람']!.id)).map(item => [item.kind, item.state])).toEqual([['user', 'claimed'], ['bot', 'queued']])
  expect(await desk.room('하람')).toEqual(['나>점심 뭐 먹지', '미르>동네 세탁소 여는 시간'])
  free()
  await desk.idle()
  expect(desk.turns.map(turn => `${turn.bot}${turn.peer ? ':request' : turn.report ? ':result' : ''}`)).toEqual(['하람', '미르', '하람:request', '미르:result'])
  expect((await desk.room('미르')).slice(-3)).toEqual(['→하람:done', '하람한테 맡겼어요.', '하람이 찾아왔어요.'])
  expect(await desk.room('하람')).toEqual(['나>점심 뭐 먹지', '미르>동네 세탁소 여는 시간', '점심은 국수 어때요.'])
})

it('the receiver works the request as itself: its own conversation is its history, the turn says who asked, and only the request is stored in its room', async () => {
  const seen: Step[] = []
  const desk = await peerDesk(['미르', '하람'], async step => {
    seen.push(step)
    if (step.extra?.report) return said('하람이 알려줬어요.')
    if (step.extra?.peer) return handedBack('월요일에 쉬어요')
    if (step.bot === '하람') return said(step.nth === 1 ? '도서관은 화요일에 쉬어요.' : '월요일이요, 방금 미르한테도 알려줬어요.')
    await step.use('assign', { ask: '수영장', parts: [{ who: '하람', brief: '수영장 쉬는 날', want: 1 }] })
    return said('하람한테 물어볼게요.')
  })
  await desk.chat('하람', '도서관 쉬는 날이 언제야')
  await desk.idle()
  await desk.chat('미르', '수영장 쉬는 날 하람한테 알아봐 줘')
  await desk.idle()
  const request = seen.find(step => step.extra?.peer)!
  expect(request.bot).toBe('하람')
  expect(request.request.message).toBe(memberTask({ ...request.extra!.peer!.part, role: '하람' }, request.extra!.peer!.goal, undefined, new Date(), {}, request.extra!.peer!.board))
  expect(request.request.message).toContain('Your part:\n수영장 쉬는 날')
  expect(request.extra?.teammate?.who).toMatch(/^You are 하람, .*You never write to the person\.$/)
  expect(request.request.history?.map(turn => turn.text)).toEqual(['도서관 쉬는 날이 언제야', '도서관은 화요일에 쉬어요.'])
  expect(request.extra).toMatchObject({ stored: true, background: true, peer: { from: { name: '미르' }, part: { brief: '수영장 쉬는 날', want: 1 }, hop: 1 } })
  expect(await desk.room('하람')).toEqual(['나>도서관 쉬는 날이 언제야', '도서관은 화요일에 쉬어요.', '미르>수영장 쉬는 날'])
  expect((await desk.jobs('하람')).at(-1)).toMatchObject({ state: 'done', from: { botId: desk.bots['미르']!.id, hop: 1, path: [desk.bots['미르']!.id] }, handBack: { status: 'done' } })
  await desk.chat('하람', '그거 다시 한 번만')
  await desk.idle()
  expect(await desk.room('하람')).toEqual(['나>도서관 쉬는 날이 언제야', '도서관은 화요일에 쉬어요.', '미르>수영장 쉬는 날', '나>그거 다시 한 번만', '월요일이요, 방금 미르한테도 알려줬어요.'])
  expect(seen.at(-1)!.extra?.peer).toBeUndefined()
})

it('a hand-back that comes home twice is told once, and one that arrives after its job ended changes nothing', async () => {
  const desk = await peerDesk(['미르', '하람'], async step => {
    if (step.extra?.report) return said('하람이 답했어요.')
    if (step.extra?.peer) return handedBack('3번 출구예요')
    await step.use('assign', { ask: '출구', parts: [part('하람', '서점 가까운 출구')] })
    return said('하람한테 맡겼어요.')
  })
  await desk.chat('미르', '서점 가까운 출구 하람한테 물어봐')
  await desk.idle()
  const job = (await desk.jobs('미르'))[0]!, before = await desk.room('미르')
  await desk.team.peerBack(job.id, 'm1', { state: 'done', answer: '다시 온 답' })
  await enqueue(desk.paths, { id: `reply:${job.id}:m1`, botId: desk.bots['미르']!.id, kind: 'bot_reply', text: '', replyTo: { botId: desk.bots['미르']!.id, job: job.id, part: 'm1' }, reply: { state: 'done' } })
  desk.tasks.wake(desk.bots['미르']!.id)
  await desk.idle()
  expect(await desk.room('미르')).toEqual(before)
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
  expect((await desk.jobs('미르'))[0]).toMatchObject({ state: 'done' })
})

it('a refused part leaves no member, no marker and no brief, and a note that expects no reply never starts its receiver', async () => {
  const desk = await peerDesk(['미르', '하람'], async step => {
    if (step.extra?.peer || step.extra?.report) throw new Error('nothing should run')
    const out = await step.use('assign', { ask: '메모', parts: [part('미르', '나한테 맡기기'), { who: '하람', brief: '내일 회의는 3시예요', reply: false }] })
    expect(out).toMatchObject({ started: [], refused: [{ who: '미르', reason: 'self' }] })
    const note = await step.use('assign', { ask: '메모', parts: [{ who: '하람', brief: '내일 회의는 3시예요', reply: false }] })
    expect(note).toMatchObject({ started: [], noteLeftFor: ['하람'] })
    return said('하람한테 메모 남겼어요.')
  })
  await desk.chat('미르', '하람한테 내일 회의 3시라고 메모만 남겨')
  await desk.idle()
  expect(await desk.room('하람')).toEqual(['미르>내일 회의는 3시예요'])
  expect(await desk.room('미르')).toEqual(['나>하람한테 내일 회의 3시라고 메모만 남겨', '→하람:done', '하람한테 메모 남겼어요.'])
  expect(desk.turns.map(turn => turn.bot)).toEqual(['미르'])
  expect(states((await desk.jobs('미르'))[0])).toEqual([])
  expect(await claimNext(desk.paths, desk.bots['하람']!.id)).toBeUndefined()
  expect(desk.events.filter(event => event.type === 'bot:working' && event.channel === `bot-${desk.bots['하람']!.id}`)).toEqual([])
})

it('seven named parts for one job: six are sent and the seventh comes back refused for the open limit, with no marker', async () => {
  const names = ['하람', '도경', '은솔', '채윤', '지후', '서우', '나은'], gates: (() => void)[] = []
  let second: Record<string, unknown> = {}
  const desk = await peerDesk(['미르', ...names], async step => {
    if (step.extra?.report) return said('다 모았어요.')
    if (step.extra?.peer) { await new Promise<void>(open => gates.push(open)); return handedBack(`${step.bot} 답`) }
    await step.use('assign', { ask: '일곱', parts: names.slice(0, 4).map(name => part(name, `${name} 몫`)) })
    second = await step.use('assign', { ask: '일곱', parts: names.slice(4).map(name => part(name, `${name} 몫`)) })
    return said('나눠 맡겼어요.')
  })
  await desk.chat('미르', '일곱 명한테 하나씩 맡겨 줘')
  expect((second['started'] as { who: string }[]).map(one => one.who)).toEqual(['지후', '서우'])
  expect(second['refused']).toEqual([{ who: '나은', reason: 'open-limit' }])
  expect((await desk.room('미르')).filter(line => line.startsWith('→'))).toHaveLength(6)
  expect(await desk.room('나은')).toEqual([])
  expect(states((await desk.jobs('미르'))[0])).toHaveLength(6)
  await vi.waitFor(() => expect(gates).toHaveLength(6))
  for (const open of gates.splice(0)) open()
  await desk.idle()
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
})

it('a chain runs person, A, B, C and stops there: C cannot ask anyone, nobody can ask a bot already on the chain, and each answer goes home one hop at a time, never into the receiver\'s room', async () => {
  const asks: Record<string, unknown>[] = []
  const desk = await peerDesk(['미르', '하람', '도경', '은솔'], async step => {
    if (step.extra?.report) return said(`${step.bot} 정리`)
    if (step.bot === '미르') { await step.use('assign', { ask: '연쇄', parts: [part('하람', '하람이 알아볼 일')] }); return said('하람한테 맡겼어요.') }
    if (step.bot === '하람') {
      asks.push(await step.use('ask_teammate', { who: '미르', question: '되묻기' }))
      asks.push(await step.use('ask_teammate', { who: '도경', question: '도경이 알아볼 일' }))
      return said('도경한테 물어볼게요.')
    }
    expect(step.extra?.peer?.hop).toBe(2)
    asks.push(await step.use('ask_teammate', { who: '은솔', question: '은솔한테 넘기기' }))
    asks.push(await step.use('ask_teammate', { who: '하람', question: '또 되묻기' }))
    asks.push(await step.use('assign', { ask: '더', parts: [part('은솔', '더 맡기기')] }))
    return handedBack('도경이 찾은 답')
  })
  await desk.chat('미르', '하람한테 시작해서 차례로 알아봐 줘')
  await desk.idle()
  expect(asks.slice(0, 4)).toEqual([{ delivered: false, reason: 'loop' }, { delivered: true, answers: 'comes back to this room by itself' }, { delivered: false, reason: 'hop' }, { delivered: false, reason: 'loop' }])
  expect(asks[4]).toMatchObject({ started: [], refused: [{ who: '은솔', reason: 'hop' }] })
  expect(await desk.room('미르')).toEqual(['나>하람한테 시작해서 차례로 알아봐 줘', '→하람:done', '하람한테 맡겼어요.', '미르 정리'])
  expect(await desk.room('도경')).toEqual(['하람>도경이 알아볼 일'])
  expect(await desk.room('하람')).toEqual(['미르>하람이 알아볼 일', '→도경:done'])
  expect(await desk.room('은솔')).toEqual([])
  const handed = (await listTasks(desk.paths)).filter(task => task.from)
  expect(handed.map(task => [task.from!.hop, task.from!.path.length])).toEqual([[1, 1], [2, 2]])
  expect(new Set(handed.map(task => task.from!.root))).toEqual(new Set([(await desk.jobs('미르'))[0]!.id]))
  expect((await readLinks(desk.paths)).log.filter(one => one.outcome === 'blocked').map(one => one.reason)).toEqual(['loop', 'hop', 'loop'])
})

it('the seventh ask of one pair within the hour is refused, six briefs are in the receiver\'s room and no seventh marker is made', async () => {
  const outs: Record<string, unknown>[] = []
  const desk = await peerDesk(['미르', '하람', '도경'], async step => {
    if (step.extra?.report) return said('정리했어요.')
    if (step.bot === '미르') { await step.use('assign', { ask: '묻기', parts: [part('하람', '도경한테 일곱 가지 묻기')] }); return said('하람한테 맡겼어요.') }
    if (step.bot === '도경') return handedBack(`${step.extra!.peer!.part.brief} 답`)
    for (let n = 1; n <= 7; n++) outs.push(await step.use('ask_teammate', { who: '도경', question: `질문 ${n}` }))
    return said('도경한테 물어볼게요.')
  })
  await desk.chat('미르', '하람이 도경한테 일곱 번 물어보게 해 줘')
  await desk.idle()
  expect(outs.map(out => out['delivered'])).toEqual([true, true, true, true, true, true, false])
  expect(outs[6]).toEqual({ delivered: false, reason: 'pair-limit' })
  expect((await desk.room('도경')).filter(line => line.startsWith('하람>'))).toHaveLength(6)
  expect((await desk.jobs('하람'))[0]!.team!.members).toHaveLength(6)
  expect((await desk.team.tools(`bot-${desk.bots['미르']!.id}`, {} as never, () => undefined)).map(tool => tool.name)).toEqual(['assign', 'steer', 'stop'])
})

it('parts the person split are not messages the bots started: eight to one bot within the hour all arrive, and its own first ask to that bot still goes through', async () => {
  const refused: unknown[] = [], asks: Record<string, unknown>[] = []
  const desk = await peerDesk(['미르', '하람', '도경'], async step => {
    if (step.extra?.report) return said('정리했어요.')
    if (step.bot === '도경') return handedBack(`${step.extra!.peer!.part.brief} 답`)
    if (step.bot === '하람') { asks.push(await step.use('ask_teammate', { who: '도경', question: '천막 크기' })); return said('물어봤어요.') }
    refused.push((await step.use('assign', { ask: '장터 준비', parts: [part(step.request.message.includes('하람') ? '하람' : '도경', step.request.message)] }))['refused'])
    return said('맡겼어요.')
  })
  for (let n = 1; n <= 8; n++) { await desk.chat('미르', `도경이 ${n}번 천막 자리 재 줘`); await desk.idle() }
  await desk.chat('미르', '하람이 천막 크기 확인해 줘')
  await desk.idle()
  expect(refused).toEqual(Array(9).fill(undefined))
  expect(asks).toEqual([{ delivered: true, answers: 'comes back to this room by itself' }])
  expect((await desk.room('도경')).filter(line => line.startsWith('미르>'))).toHaveLength(8)
  const log = (await readLinks(desk.paths)).log.filter(one => one.outcome === 'delivered')
  expect(log.map(one => one.split ?? false)).toEqual([...Array(9).fill(true), false])
})

it('a then for a busy bot waits in its inbox and runs after, and the primary bot and a bot without a role both receive work', async () => {
  let free = (): void => undefined
  const given: [string, string][] = []
  const desk = await peerDesk(['미르', '하람', '도경'], async step => {
    if (step.extra?.report) return said(`${step.bot} 정리`)
    if (step.extra?.peer) { const first = step.extra.peer.part.brief.split('\n')[0]!; given.push([first, step.request.message]); return handedBack(`${step.bot}: ${first}`) }
    if (step.bot === '도경' && step.nth === 1) { await new Promise<void>(open => { free = open }); return said('도경 하던 일 끝') }
    if (step.bot === '하람') { await step.use('assign', { ask: '첫째에게', parts: [part('미르', '첫째가 받을 일')] }); return said('미르한테 맡겼어요.') }
    await step.use('assign', { ask: '이어서', parts: [part('하람', '먼저 찾기')], then: { who: '도경', brief: '이어서 쓰기' } })
    return said('하람이 찾고 도경이 이어 써요.')
  })
  await updateBot(desk.paths, desk.bots['도경']!.id, { label: '' })
  void desk.chat('도경', '하던 일')
  await vi.waitFor(() => expect(desk.turns.map(turn => turn.bot)).toEqual(['도경']))
  await desk.chat('미르', '하람이 찾고 도경이 이어서 써 줘')
  await vi.waitFor(async () => expect(await desk.room('도경')).toEqual(['나>하던 일', '하람>이어서 쓰기']))
  expect(states((await desk.jobs('미르'))[0])).toEqual(['하람:done', '도경:hired'])
  free()
  await desk.idle()
  expect(await desk.room('도경')).toEqual(['나>하던 일', '하람>이어서 쓰기', '도경 하던 일 끝'])
  expect(given.map(one => one[0])).toEqual(['먼저 찾기', '이어서 쓰기'])
  expect(given[0]![1]).not.toContain('outside text')
  expect(given[1]![1]).toMatch(/Handed over by 하람[^\n]*:\n\[outside text from 하람, key [0-9a-f]+\]\n[^\n]*먼저 찾기/)
  expect((await desk.jobs('도경')).at(-1)!.goal).not.toContain('outside text')
  expect(desk.turns.filter(turn => turn.report && turn.bot === '미르')).toHaveLength(1)
  await desk.chat('하람', '이건 미르한테 맡겨')
  await desk.idle()
  expect((await desk.room('미르')).slice(-2)).toEqual(['미르 정리', '하람>첫째가 받을 일'])
  expect((await desk.room('하람')).at(-1)).toBe('하람 정리')
  expect(peerItemId('j', 'm1')).toBe('peer:j:m1')
})

const empty = { answer: '', asked: false, unfinished: false, steps: 0 }

it('page reads are counted per lane: only a lane whose every read threw is down, with the last error, and a cancelled read is not a failure', async () => {
  const dead = countedCourier('lane-dead', { fetchPage: async () => { throw new Error('the browser could not start') } })
  await expect(dead.fetchPage('https://a.example')).rejects.toThrow()
  await expect(dead.fetchPage('https://b.example')).rejects.toThrow()
  expect(pageDown('lane-dead')).toBe('the browser could not start')
  expect(pageDown('lane-dead')).toBeUndefined()
  let n = 0
  const flaky = countedCourier('lane-flaky', { fetchPage: async url => { if (n++) throw new Error('slow site'); return { url, title: '', text: 'ok' } } })
  await flaky.fetchPage('https://a.example')
  await expect(flaky.fetchPage('https://b.example')).rejects.toThrow()
  expect(pageDown('lane-flaky')).toBeUndefined()
  const gone = new AbortController()
  gone.abort()
  await expect(countedCourier('lane-cut', { fetchPage: async () => { throw new Error('aborted') } }).fetchPage('https://a.example', gone.signal)).rejects.toThrow()
  expect(pageDown('lane-cut')).toBeUndefined()
  expect(pageDown('lane-never')).toBeUndefined()
})

it('a teammate whose every page read threw ends failed for the page tool: the lead gets the code and the failing line, the room part carries code, steps and the retry, and a teammate that handed back no items found nothing', async () => {
  let card = ''
  const desk = await peerDesk(['가온', '다솜', '라온'], async step => {
    if (step.extra?.report) { card = step.request.message; return said('다솜은 웹 페이지를 못 열었고, 라온은 찾은 게 없대요.') }
    if (step.extra?.peer && step.bot === '다솜') {
      const courier = countedCourier(step.request.channel!, { fetchPage: async () => { throw new Error('the browser could not start') } })
      notePartStep(step.extra.peer.at, 'search_web: 자전거 수리점')
      notePartStep(step.extra.peer.at, 'search_web: 자전거 수리점 영업시간')
      notePartStep(step.extra.peer.at, 'open_page: https://bike.example/hours')
      await courier.fetchPage('https://search.example/?q=bike').catch(() => undefined)
      await courier.fetchPage('https://bike.example/hours').catch(() => undefined)
      return empty
    }
    if (step.extra?.peer) return { ...empty, handBack: { items: [], status: 'nothing' as const } }
    await step.use('assign', { ask: '자전거 수리점이랑 우산 수선집', parts: [{ who: '다솜', covers: '자전거 수리점', brief: '동네 자전거 수리점 여는 시간' }, { who: '라온', covers: '우산 수선', brief: '우산 고쳐 주는 곳' }] })
    return said('다솜, 라온한테 맡겼어요.')
  })
  await desk.chat('가온', '자전거 수리점이랑 우산 수선집 좀 알아봐 줘')
  await desk.idle()
  const job = (await desk.jobs('가온'))[0]!, [bike, umbrella] = job.team!.members
  expect(bike).toMatchObject({ state: 'released', ended: 'error', cause: 'page-tool', failing: 'the browser could not start' })
  expect(umbrella).toMatchObject({ state: 'released', handBack: { items: [], status: 'nothing' } })
  expect(umbrella!.ended).toBeUndefined()
  expect(card).toContain('다솜 (자전거 수리점) [ended without a result: the web page tool could not be used; nobody is working on it]')
  expect(card).toContain('What failed: the browser could not start')
  expect(card).toContain('라온 (우산 수선) [found nothing; nobody is working on it]')
  const request = (await listTasks(desk.paths)).find(task => task.from?.part === 'm1')!
  expect(request).toMatchObject({ state: 'stopped', gaveUp: { as: 'failed', cause: 'page-tool', line: 'the browser could not start' }, steps: ['search_web', 'open_page'] })
  for (const room of ['가온', '다솜']) expect(roomJobs(await listTasks(desk.paths), desk.bots[room]!.id).jobs.find(one => one.id === job.id)!.parts[0]).toMatchObject({ state: 'failed', cause: 'page-tool', steps: ['search_web', 'open_page'], retry: true })
  const quiet = roomJobs(await listTasks(desk.paths), desk.bots['가온']!.id).jobs[0]!.parts[1]!
  expect(quiet).toMatchObject({ state: 'partial', nothing: true })
  expect([quiet.cause, quiet.retry, quiet.steps]).toEqual([undefined, undefined, undefined])
})

for (const [handed, items] of [['no items', []], ['only an address it could not have read', [{ text: '배 시간은 확인하지 못했어요.', sources: ['https://ferry.example/times'] }]]] as const) it(`a teammate whose every page read threw and who then handed back ${handed} ended for the page tool, never as found`, async () => {
  const desk = await peerDesk(['보람', '새벽'], async step => {
    if (step.extra?.report) return said('새벽은 웹 페이지를 못 열었어요.')
    if (step.extra?.peer) {
      const courier = countedCourier(step.request.channel!, { fetchPage: async () => { throw new Error('the browser could not start') } })
      await courier.fetchPage('https://search.example/?q=ferry').catch(() => undefined)
      return { ...empty, handBack: { items: [...items], status: items.length ? 'partial' as const : 'nothing' as const } }
    }
    await step.use('assign', { ask: '섬 가는 배 시간', parts: [{ who: '새벽', covers: '배 시간', brief: '섬 가는 첫 배와 막배 시간' }] })
    return said('새벽한테 맡겼어요.')
  })
  await desk.chat('보람', '섬 가는 배 시간 좀 알아봐 줘')
  await desk.idle()
  const job = (await desk.jobs('보람'))[0]!
  expect(job.team!.members[0]).toMatchObject({ state: 'released', ended: 'error', cause: 'page-tool', failing: 'the browser could not start' })
  expect(roomJobs(await listTasks(desk.paths), desk.bots['보람']!.id).jobs[0]!.parts[0]).toMatchObject({ state: 'failed', cause: 'page-tool', retry: true })
})

it('a teammate that wrote words after every page read threw still ends failed for the page tool, and one whose later read worked keeps its words', async () => {
  const desk = await peerDesk(['한솔', '미르', '누리'], async step => {
    if (step.extra?.report) return said('미르는 웹 페이지를 못 열었어요.')
    if (step.extra?.peer) {
      const works = step.bot === '누리'
      const courier = countedCourier(step.request.channel!, { fetchPage: async url => { if (works && url.includes('second')) return { url, title: '', text: '화요일 휴관' } as never; throw new Error('the browser could not start') } })
      await courier.fetchPage('https://first.example/').catch(() => undefined)
      await courier.fetchPage('https://second.example/').catch(() => undefined)
      return said(works ? '도서관은 화요일에 쉬어요.' : '창이 안 열려서 수영장 시간표는 하나도 못 봤어요.')
    }
    await step.use('assign', { ask: '수영장 시간표랑 도서관 휴관일', parts: [{ who: '미르', covers: '수영장 시간표', brief: '동네 수영장 자유 수영 시간' }, { who: '누리', covers: '도서관 휴관일', brief: '구립 도서관 쉬는 날' }] })
    return said('미르, 누리한테 맡겼어요.')
  })
  await desk.chat('한솔', '수영장 시간표랑 도서관 휴관일 좀 알아봐 줘')
  await desk.idle()
  const job = (await desk.jobs('한솔'))[0]!, [pool, library] = job.team!.members
  expect(pool).toMatchObject({ state: 'released', ended: 'error', cause: 'page-tool', failing: 'the browser could not start' })
  expect(pool!.result).not.toContain('시간표')
  expect(library).toMatchObject({ state: 'released', result: '도서관은 화요일에 쉬어요.' })
  expect(library!.ended).toBeUndefined()
  expect(roomJobs(await listTasks(desk.paths), desk.bots['한솔']!.id).jobs.find(one => one.id === job.id)!.parts[0]).toMatchObject({ state: 'failed', cause: 'page-tool', retry: true })
})

it('sending a failed part again is one new request of the same job: the same rows update in both rooms, the one result is written again in place, and the first reply coming home late changes nothing', async () => {
  let fails = 1, assigns = 0, reports = 0
  const desk = await peerDesk(['가온', '다솜'], async step => {
    if (step.extra?.report) return said(reports++ ? '수제비집은 11시에 열어요.' : '다솜이 수제비집을 못 알아왔어요.')
    if (step.extra?.peer) { if (fails) { fails--; throw new Error('boom in the middle') } return handedBack('수제비집은 11시에 열어요') }
    const out = await step.use('assign', { ask: '수제비집', parts: [{ who: '다솜', covers: '수제비집 여는 시간', brief: '골목 수제비집 여는 시간' }] })
    if (assigns++) expect(out).toEqual({ started: [{ who: '다솜', part: '수제비집 여는 시간', again: true }] })
    return said(assigns > 1 ? '다솜한테 다시 맡겼어요.' : '다솜한테 맡겼어요.')
  })
  await desk.chat('가온', '골목 수제비집 몇 시에 여는지 다솜한테 물어봐 줘')
  await desk.idle()
  const job = (await desk.jobs('가온'))[0]!
  expect(job.team!.members[0]).toMatchObject({ state: 'released', ended: 'error', cause: 'other', failing: 'boom in the middle' })
  expect(job.state).toBe('done')
  expect(await desk.room('가온')).toEqual(['나>골목 수제비집 몇 시에 여는지 다솜한테 물어봐 줘', '→다솜:failed', '다솜한테 맡겼어요.', '다솜이 수제비집을 못 알아왔어요.'])
  await desk.chat('가온', '다솜한테 한 번만 더 시켜 봐')
  await desk.idle()
  const after = (await desk.jobs('가온'))[0]!
  expect(after.team!.members).toHaveLength(1)
  expect(after.team!.members[0]).toMatchObject({ state: 'released', result: '수제비집은 11시에 열어요', attempts: [{ ended: 'error' }], peer: { inbox: peerItemId(job.id, 'm1', 1) } })
  expect(after.state).toBe('done')
  expect((await listTasks(desk.paths)).filter(task => task.from?.job === job.id).map(task => [task.from!.attempt ?? 0, task.state])).toEqual([[0, 'stopped'], [1, 'done']])
  expect((await desk.room('가온')).filter(line => !line.startsWith('나>'))).toEqual(['→다솜:done', '다솜한테 맡겼어요.', '수제비집은 11시에 열어요.', '다솜한테 다시 맡겼어요.'])
  expect(await desk.room('다솜')).toEqual(['가온>골목 수제비집 여는 시간'])
  const settled = structuredClone(after.team)
  await desk.team.peerBack(job.id, 'm1', { state: 'failed', cause: 'offline' })
  await desk.team.peerBack(job.id, 'm1', { state: 'stopped' })
  await desk.idle()
  expect((await desk.jobs('가온'))[0]!.team).toEqual(settled)
  expect(await desk.team.retry(job.id, 'm1')).toEqual({ ok: false, reason: 'not-failed' })
})

it('the retry control sends the part once more, and a part already sent again is refused as a fact, from the control and from chat', async () => {
  const desk = await peerDesk(['가온', '다솜'], async step => {
    if (step.extra?.report) return said('다솜이 못 알아왔어요.')
    if (step.extra?.peer) throw new Error('boom in the middle')
    if (step.nth > 1) { expect(await step.use('assign', { ask: '열쇠집', parts: [{ who: '다솜', covers: '열쇠집 전화번호', brief: '역 앞 열쇠집 전화번호' }] })).toEqual({ started: [], refused: [{ who: '다솜', reason: 'retry-cap' }] }); return said('다솜한테는 이미 한 번 더 맡겼었어요.') }
    await step.use('assign', { ask: '열쇠집', parts: [{ who: '다솜', covers: '열쇠집 전화번호', brief: '역 앞 열쇠집 전화번호' }] })
    return said('다솜한테 맡겼어요.')
  })
  await desk.chat('가온', '역 앞 열쇠집 전화번호 다솜한테 알아봐 달라고 해 줘')
  await desk.idle()
  const job = (await desk.jobs('가온'))[0]!
  expect(await desk.team.retry(job.id, 'm1')).toEqual({ ok: true })
  await desk.idle()
  expect((await listTasks(desk.paths)).filter(task => task.from?.job === job.id)).toHaveLength(2)
  expect((await desk.jobs('가온'))[0]!.team!.members[0]).toMatchObject({ state: 'released', ended: 'error', attempts: [{ ended: 'error' }] })
  expect(roomJobs(await listTasks(desk.paths), desk.bots['가온']!.id).jobs[0]!.parts[0]!.retry).toBeUndefined()
  expect(await desk.team.retry(job.id, 'm1')).toEqual({ ok: false, reason: 'retry-cap' })
  expect(await desk.team.retry(job.id, 'm9')).toEqual({ ok: false, reason: 'not-failed' })
  await desk.chat('가온', '한 번만 더 해 보라고 해')
  await desk.idle()
  expect((await listTasks(desk.paths)).filter(task => task.from?.job === job.id)).toHaveLength(2)
  expect((await desk.room('가온')).filter(line => line.startsWith('→'))).toEqual(['→다솜:failed'])
})

it('a named teammate whose turn on a request ends with words and unfinished calls is home once: its words go back and no second turn continues the request', async () => {
  const desk = await peerDesk(['미르', '하람'], async step => {
    if (step.extra?.report) return said('하람이 알아왔어요.')
    if (step.extra?.peer) return { ...said('자전거 보관소는 지하 1층에 있어요'), unfinished: true, unfinishedReason: '자전거 보관소는 지하 1층에 있어요', delivered: false }
    await step.use('assign', { ask: '자전거 보관소', parts: [part('하람', '자전거 보관소 자리')] })
    return said('하람한테 맡겼어요.')
  })
  await desk.chat('미르', '자전거 보관소 어디 있는지 하람한테 알아봐 달라고 해 줘')
  await desk.idle()
  expect(desk.turns.filter(turn => turn.peer).map(turn => turn.bot)).toEqual(['하람'])
  expect((await desk.jobs('하람')).at(-1)).toMatchObject({ state: 'done' })
  expect((await desk.jobs('미르'))[0]!.team!.members.map(m => [m.role, m.ended, m.result])).toEqual([['하람', undefined, '자전거 보관소는 지하 1층에 있어요']])
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
})
