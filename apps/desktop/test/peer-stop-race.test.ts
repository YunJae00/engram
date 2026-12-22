import { expect, it, vi } from 'vitest'
import { listTasks, openItems, peerItemId, sendPeer, updateTask } from 'core'
import { handedBack, peerDesk, said, type Script } from './peer-desk.js'

const names = vi.hoisted(() => ({ hold: false, held: [] as (() => void)[] }))
vi.mock('core', async importOriginal => {
  const real = await importOriginal<typeof import('core')>()
  return { ...real, loadBots: async (...args: Parameters<typeof real.loadBots>) => { if (names.hold) await new Promise<void>(go => names.held.push(go)); return real.loadBots(...args) } }
})

const marker = vi.hoisted(() => ({ hold: false, held: [] as (() => void)[] }))
vi.mock('core/src/sent-record', async importOriginal => {
  const real = await importOriginal<typeof import('core/src/sent-record')>()
  return { ...real, recordSent: async (...args: Parameters<typeof real.recordSent>) => { if (marker.hold) await new Promise<void>(go => marker.held.push(go)); return real.recordSent(...args) } }
})

let assigned: Promise<unknown> = Promise.resolve()
const lead: Script = async step => {
  if (step.extra?.peer) return handedBack('늦게 한 일')
  assigned = step.use('assign', { ask: '장터 준비', parts: [{ who: '수수', brief: '천막 빌릴 곳' }] })
  await assigned
  return said('수수한테 맡겼어요.')
}

it.each([1, 2])('a stop that lands while the sender\'s name is being read (read %i) sends no request, starts no teammate and leaves no marker at work', async read => {
  Object.assign(names, { hold: false, held: [] })
  const desk = await peerDesk(['보리', '수수'], async step => { names.hold = !step.extra?.peer; return lead(step) })
  const chat = desk.chat('보리', '장터 준비 나눠서 해 줘').catch(() => undefined)
  for (let n = 1; n < read; n++) { await vi.waitFor(() => expect(names.held).toHaveLength(n)); names.held[n - 1]!() }
  await vi.waitFor(() => expect(names.held).toHaveLength(read))
  names.hold = false
  await desk.stop('보리')
  names.held[read - 1]!()
  await chat
  await assigned
  await desk.idle()
  expect((await listTasks(desk.paths)).map(task => task.state)).toEqual(['stopped'])
  expect(await openItems(desk.paths)).toEqual([])
  expect(desk.turns.filter(turn => turn.bot === '수수')).toEqual([])
  expect((await desk.room('보리')).filter(line => line.startsWith('→') && !line.endsWith(':stopped'))).toEqual([])
  expect(await desk.room('수수')).toEqual([])
})

it('a stop that lands after the request is in line and before its marker is stored ends with the marker reading stopped', async () => {
  const desk = await peerDesk(['보리', '수수'], lead)
  names.hold = false
  Object.assign(marker, { hold: true, held: [] })
  const chat = desk.chat('보리', '장터 준비 나눠서 해 줘').catch(() => undefined)
  await vi.waitFor(() => expect(marker.held).toHaveLength(1))
  marker.hold = false
  await desk.stop('보리')
  marker.held[0]!()
  await chat
  await assigned
  await desk.idle()
  expect((await desk.room('보리')).filter(line => line.startsWith('→'))).toEqual(['→수수:stopped'])
  expect(desk.turns.filter(turn => turn.bot === '수수')).toEqual([])
})

it('a request left in line by an app that quit in the middle of a stop is dropped at the next launch, not started', async () => {
  names.hold = false
  const first = await peerDesk(['보리', '수수'], async () => said('네.'))
  await first.chat('보리', '장터 준비')
  await first.idle()
  const job = (await first.jobs('보리'))[0]!, to = first.bots['수수']!
  await updateTask(first.paths, job.id, task => { task.state = 'running' })
  expect((await sendPeer(first.paths, { task: job, part: { id: 'm1', brief: '천막 빌릴 곳' }, from: { id: job.botId, name: '보리' }, to: { id: to.id, name: '수수' } })).ok).toBe(true)
  await updateTask(first.paths, job.id, task => { task.state = 'stopped' })
  expect((await openItems(first.paths)).map(item => item.id)).toEqual([peerItemId(job.id, 'm1')])
  const second = await peerDesk([], lead, first.paths)
  await second.tasks.resume(() => second.team.resume())
  second.tasks.wake(to.id)
  await second.idle()
  expect(second.turns).toEqual([])
})
