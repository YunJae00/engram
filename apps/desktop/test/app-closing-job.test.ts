import { expect, it, vi } from 'vitest'
import { listTasks, readBotTranscript, settleMember, updateTask, type TeamMember } from 'core'
import { done, setup } from './task-runner-fixture.js'

const NOW = () => new Date().toISOString()
const part: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '하늘', brief: '역 앞 주차장 요금 알아보기', botId: 'mate-m1', lookup: true, background: true, state: 'working', sessionKey: 'team-x-m1', hiredAt: NOW() }

it('a result step cut off by the app closing leaves the job for the next launch, with no limit line, and the next launch writes the result', async () => {
  let quitting = false
  const s = await setup(async (_request, turn, extra) => {
    if (turn === 1) {
      await updateTask(s.paths, (await listTasks(s.paths))[0]!.id, t => { t.team = { members: [{ ...part }], ask: '역 앞 주차장 요금', hires: 1, maxHires: 6, maxDepth: 2, big: false } })
      return done('하늘한테 맡겼어요.')
    }
    if (!extra?.report) return done('')
    quitting = true
    throw new Error('process terminated by signal SIGTERM')
  }, undefined, undefined, undefined, () => quitting)
  await s.chat('하늘이한테 역 앞 주차장 요금 좀 찾아 달라고 전해')
  const id = (await listTasks(s.paths))[0]!.id
  await updateTask(s.paths, id, t => { settleMember(t.team!.members[0]!, { answer: '', handBack: { items: [{ text: '1시간 2,000원', sources: ['https://park.example/fee'] }], status: 'done' } }, NOW()) })
  await s.runner.report(id, 'bot-bot-1')
  await vi.waitFor(() => expect(s.sent.filter(one => one.extra?.report)).toHaveLength(1))
  await vi.waitFor(() => expect(s.runner.activeChannels()).toEqual([]))
  expect(s.events.filter(event => event.type === 'chat:error')).toEqual([])
  expect((await readBotTranscript(s.paths, 'bot-1')).filter(turn => turn.error)).toEqual([])
  expect((await listTasks(s.paths))[0]!.state).not.toBe('failed')

  const next = await setup(async (_request, _turn, extra) => done(extra?.report ? '역 앞 주차장은 1시간에 2,000원이에요.' : ''), undefined, s.paths)
  await next.runner.resume()
  await vi.waitFor(async () => expect((await listTasks(next.paths))[0]!.state).toBe('done'))
  expect(next.delivered).toContain('역 앞 주차장은 1시간에 2,000원이에요.')
  expect(next.events.filter(event => event.type === 'chat:error')).toEqual([])
})
