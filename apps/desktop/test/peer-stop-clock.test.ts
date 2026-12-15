import { expect, it, vi } from 'vitest'
import { listTasks, openItems } from 'core'
import { fakeClockEach } from './helpers/fake-clock.js'
import { peerDesk, said, type Step } from './peer-desk.js'

fakeClockEach()

const never = (step: Step): Promise<never> => new Promise((_, stop) => step.stopped.addEventListener('abort', () => stop(new Error('aborted'))))

it('a stop at the root of a chain of three bots ends every job of the chain and empties the inboxes within 3 s on the clock', async () => {
  const desk = await peerDesk(['미르', '하람', '도경', '은솔'], async step => {
    if (step.bot === '미르') { await step.use('assign', { ask: '차례로', parts: [{ who: '하람', brief: '하람이 맡은 일' }, { who: '은솔', brief: '은솔이 맡은 일' }] }); return said('둘한테 맡겼어요.') }
    if (step.bot === '하람') { await step.use('ask_teammate', { who: '도경', question: '도경이 맡은 일' }); return said('도경한테 물어볼게요.') }
    return never(step)
  })
  await desk.chat('미르', '차례로 넘겨서 알아봐 줘')
  await vi.waitFor(() => expect(desk.turns.filter(turn => turn.peer).map(turn => turn.bot).sort()).toEqual(['도경', '은솔', '하람']))
  await vi.waitFor(async () => expect((await desk.jobs('하람'))[0]).toMatchObject({ state: 'waiting', awaitingEmployees: true }))
  vi.setSystemTime(new Date('2026-12-15T09:00:00.000Z'))
  const began = Date.now()
  await desk.stop('미르')
  await vi.advanceTimersByTimeAsync(1)
  expect(Date.now() - began).toBeLessThan(3_000)
  expect((await listTasks(desk.paths)).map(task => task.state)).toEqual(['stopped', 'stopped', 'stopped', 'stopped'])
  await vi.waitFor(async () => expect(await openItems(desk.paths)).toEqual([]))
  expect(desk.tasks.activeChannels()).toEqual([])
  expect(desk.turns.filter(turn => turn.report)).toEqual([])
  expect((await listTasks(desk.paths)).filter(task => task.state === 'failed')).toEqual([])
})
