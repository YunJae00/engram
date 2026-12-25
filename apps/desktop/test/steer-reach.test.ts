import { expect, it, vi } from 'vitest'
import { listTasks, openItems, peerItemId } from 'core'
import { handedBack, peerDesk, said, type Step } from './peer-desk.js'
import { rebriefLine, tellLine } from '../src/main/team-runner.js'

const part = (who: string, brief: string) => ({ who, brief })
const gate = () => { let open = (): void => {}; const shut = new Promise<void>(go => { open = go }); return { open, shut } }

it('a line for everyone reaches the teammate that is working, the one whose request still waits and the bot a teammate passed work on to, once each, and no one that has finished; no part opens and nothing counts against a limit', async () => {
  const LINE = '입장료 없는 곳만 골라 줘'
  const busy = gate(), go = gate(), heard: Record<string, string[]> = {}, briefs: Record<string, string> = {}
  const work = async (step: Step): Promise<ReturnType<typeof handedBack>> => { await go.shut; heard[step.bot] = step.heard(); briefs[step.bot] = step.extra!.peer!.part.brief; return handedBack(`${step.bot} 찾음`) }
  const desk = await peerDesk(['미르', '하람', '도경', '은솔', '가온', '새벽'], async step => {
    if (step.extra?.report) return said(`${step.bot} 정리`)
    if (step.bot === '미르') { await step.use('assign', { ask: '주말 나들이 장소', parts: [part('하람', '수목원 찾아줘'), part('도경', '미술관 찾아줘'), part('가온', '전망대 찾아줘'), part('새벽', '호수 공원 찾아줘')] }); return said('넷한테 나눠 맡겼어요.') }
    if (!step.extra?.peer) { await busy.shut; return said('먼저 하던 일 끝냈어요.') }
    if (step.bot === '도경') { await step.use('ask_teammate', { who: '은솔', question: '미술관 휴관일 알아봐 줘' }); return said('은솔한테 물어볼게요.') }
    if (step.bot === '가온') return handedBack('가온 찾음')
    return work(step)
  })
  const earlier = desk.chat('새벽', '어제 하던 정리 마저 해 줘')
  await vi.waitFor(() => expect(desk.turns).toHaveLength(1))
  await desk.chat('미르', '주말에 갈 만한 곳을 넷이 나눠 찾아 줘')
  const job = async () => (await desk.jobs('미르'))[0]!
  await vi.waitFor(async () => expect((await job()).team?.members.map(m => m.state)).toEqual(['working', 'working', 'done', 'hired']))
  await vi.waitFor(() => expect(desk.turns.filter(turn => turn.peer).map(turn => turn.bot).sort()).toEqual(['가온', '도경', '은솔', '하람']))
  const before = { hires: (await job()).team!.hires, parts: (await job()).team!.members.length, open: (await openItems(desk.paths)).length }
  expect(await desk.use('미르', 'steer', { ask: '주말 나들이 장소', tell: LINE })).toEqual({ told: ['하람', '도경', '새벽', '은솔'] })
  expect({ hires: (await job()).team!.hires, parts: (await job()).team!.members.length, open: (await openItems(desk.paths)).length }).toEqual(before)
  expect([(await job()).team!.ask, (await job()).team!.told]).toEqual(['주말 나들이 장소', [LINE]])
  expect((await job()).team!.members.map(m => m.brief.endsWith(LINE))).toEqual([true, true, false, true])
  expect((await desk.jobs('도경'))[0]!.team!.told).toEqual([LINE])
  await vi.waitFor(async () => expect((await openItems(desk.paths, desk.bots['새벽']!.id)).find(item => item.kind === 'bot')?.text).toBe(`호수 공원 찾아줘\n${LINE}`))
  await vi.waitFor(async () => expect(await desk.room('새벽')).toContain(`미르>호수 공원 찾아줘\n${LINE}`))
  go.open(); busy.open()
  await earlier
  await desk.idle()
  expect(heard).toEqual({ 하람: [tellLine(LINE)], 은솔: [tellLine(LINE)], 새벽: [] })
  expect(briefs['새벽']).toBe(`호수 공원 찾아줘\n${LINE}`)
  expect((await listTasks(desk.paths)).map(task => task.state)).not.toContain('failed')
  expect((await desk.room('미르')).filter(line => line.endsWith('정리'))).toEqual(['미르 정리'])
})

it('a teammate whose part is replaced while it works gets the new brief in the turn it is in, and one whose request still waits has the request itself rewritten; neither is sent a second request', async () => {
  const busy = gate(), go = gate(), heard: Record<string, string[]> = {}, briefs: Record<string, string> = {}
  const desk = await peerDesk(['미르', '하람', '도경'], async step => {
    if (step.extra?.report) return said('미르 정리')
    if (step.bot === '미르') { await step.use('assign', { ask: '이사 준비', parts: [part('하람', '포장 이사 업체 찾아줘'), part('도경', '입주 청소 업체 찾아줘')] }); return said('둘한테 맡겼어요.') }
    if (!step.extra?.peer) { await busy.shut; return said('먼저 하던 일 끝냈어요.') }
    await go.shut
    heard[step.bot] = step.heard(); briefs[step.bot] = step.extra.peer.part.brief
    return handedBack(`${step.bot}: ${step.extra.peer.part.brief}`)
  })
  const earlier = desk.chat('도경', '지난달 영수증 묶어 줘')
  await vi.waitFor(() => expect(desk.turns).toHaveLength(1))
  await desk.chat('미르', '이사 준비를 둘이 나눠 알아봐 줘')
  const job = async () => (await desk.jobs('미르'))[0]!
  await vi.waitFor(async () => expect((await job()).team?.members.map(m => m.state)).toEqual(['working', 'hired']))
  await vi.waitFor(() => expect(desk.turns.filter(turn => turn.peer).map(turn => turn.bot)).toEqual(['하람']))
  expect(await desk.use('미르', 'steer', { ask: '이사 준비, 반포장으로', job: 'm1', replace: [{ brief: '반포장 이사 업체 찾아줘' }] })).toMatchObject({ started: [], changedInPlace: ['하람'] })
  expect(await desk.use('미르', 'steer', { ask: '이사 준비, 청소 말고 도배', job: 'm2', replace: [part('도경', '도배 업체 찾아줘')] })).toMatchObject({ started: [], changedInPlace: ['도경'] })
  expect((await job()).team!.members.map(m => [m.id, m.role, m.state, m.brief])).toEqual([['m1', '하람', 'working', '반포장 이사 업체 찾아줘'], ['m2', '도경', 'hired', '도배 업체 찾아줘']])
  await vi.waitFor(async () => expect((await openItems(desk.paths, desk.bots['도경']!.id)).filter(item => item.kind === 'bot').map(item => item.text)).toEqual(['도배 업체 찾아줘']))
  await vi.waitFor(async () => expect(await desk.room('도경')).toContain('미르>도배 업체 찾아줘'))
  expect(await desk.room('도경')).not.toContain('미르>입주 청소 업체 찾아줘')
  go.open(); busy.open()
  await earlier
  await desk.idle()
  expect(heard).toEqual({ 하람: [rebriefLine('반포장 이사 업체 찾아줘')], 도경: [] })
  expect(briefs).toEqual({ 하람: '반포장 이사 업체 찾아줘', 도경: '도배 업체 찾아줘' })
  expect(desk.turns.filter(turn => turn.peer).map(turn => turn.bot)).toEqual(['하람', '도경'])
  expect((await job()).team!.members.map(m => [m.id, m.result])).toEqual([['m1', '하람: 반포장 이사 업체 찾아줘'], ['m2', '도경: 도배 업체 찾아줘']])
})

it('a teammate taken off a job is really stopped: a request still in line is gone, a turn that is running is ended, the bot it passed work on to is ended too, and a hand-back that comes home afterwards changes nothing', async () => {
  const busy = gate(), never = gate(), ended: string[] = []
  const desk = await peerDesk(['미르', '하람', '도경', '은솔', '가온'], async step => {
    if (step.extra?.report) return said(`${step.bot} 정리`)
    if (step.bot === '미르') { await step.use('assign', { ask: '송년회 준비', parts: [part('하람', '식당 예약 알아봐 줘'), part('도경', '선물 후보 찾아줘'), part('은솔', '사회자 대본 써줘')] }); return said('셋한테 맡겼어요.') }
    if (!step.extra?.peer) { await busy.shut; return said('먼저 하던 일 끝냈어요.') }
    if (step.bot === '은솔') { await step.use('ask_teammate', { who: '가온', question: '작년 대본 찾아줘' }); return said('가온한테 물어볼게요.') }
    step.stopped.addEventListener('abort', () => ended.push(step.bot), { once: true })
    await never.shut
    return handedBack(`${step.bot} 찾음`)
  })
  const earlier = desk.chat('도경', '창고 목록 다시 세어 줘')
  await vi.waitFor(() => expect(desk.turns).toHaveLength(1))
  await desk.chat('미르', '송년회 준비를 셋이 나눠 해 줘')
  const job = async () => (await desk.jobs('미르'))[0]!
  await vi.waitFor(() => expect(desk.turns.filter(turn => turn.peer).map(turn => turn.bot).sort()).toEqual(['가온', '은솔', '하람']))
  await vi.waitFor(async () => expect((await job()).team?.members.map(m => m.state)).toEqual(['working', 'hired', 'working']))
  const id = (await job()).id, inLine = async (name: string) => (await openItems(desk.paths, desk.bots[name]!.id)).filter(item => item.kind === 'bot').map(item => item.id)
  expect(await inLine('도경')).toEqual([peerItemId(id, 'm2')])
  expect(await desk.use('미르', 'steer', { ask: '송년회 준비, 선물은 빼고', job: 'm2', replace: [] })).toMatchObject({ takenOff: ['선물 후보 찾기'] })
  expect(await inLine('도경')).toEqual([])
  expect(await desk.use('미르', 'steer', { ask: '송년회 준비, 식당도 빼고', job: 'm1', replace: [] })).toMatchObject({ takenOff: [expect.any(String)] })
  expect(ended).toEqual(['하람'])
  expect(await desk.use('미르', 'steer', { ask: '송년회 준비, 대본도 빼고', job: 'm3', replace: [] })).toMatchObject({ takenOff: [expect.any(String)] })
  expect(ended).toEqual(['하람', '가온'])
  await vi.waitFor(async () => expect((await listTasks(desk.paths)).filter(task => task.from).map(task => task.state)).toEqual(['stopped', 'stopped', 'stopped']))
  await desk.team.peerBack(id, 'm1', { state: 'done', answer: '뒤늦게 온 식당 목록' })
  expect((await job()).team!.members.map(m => [m.role, m.state, m.result])).toEqual([['하람', 'released', undefined], ['도경', 'released', undefined], ['은솔', 'released', undefined]])
  busy.open()
  await earlier
  await desk.idle()
  expect(desk.turns.filter(turn => turn.peer && turn.bot === '도경')).toEqual([])
  expect((await listTasks(desk.paths)).map(task => task.state)).not.toContain('failed')
  expect((await desk.room('미르')).join('\n')).not.toMatch(/식당 목록|찾음/)
})
