import { describe, expect, it } from 'vitest'
import { contextText, promptFor } from '../src/prompt.js'
import { continuationPrompt, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { assignTool, handBacks, steerTool } from '../src/company-tools.js'
import { scheduleTool } from '../src/schedule-tools.js'
import type { VaultPaths } from '../src/vault.js'

const part = (id: string, role: string, rest: Partial<TeamMember>): TeamMember => ({ id, parentId: null, depth: 1, role, brief: `${role} part`, botId: `bot-${id}`, background: true, state: 'done', sessionKey: id, hiredAt: '', ...rest })
const parts = [
  part('m1', '하람', { topic: '전시', result: '시립미술관 겨울 기획전은 1월 9일에 열려요. https://museum.example/winter', sources: ['https://museum.example/winter'], review: { ok: true, note: 'auto' } }),
  part('m2', '이든', { topic: '공연', state: 'working' }),
]
const task = { id: 't1', goal: '이번 겨울 시립 전시랑 공연 일정 모아줘', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { ask: '겨울 시립 전시와 공연 일정, 날짜와 링크', members: parts, hires: 2, maxHires: 8, maxDepth: 2, big: false } } as unknown as DelegatedTask
const host = {} as Parameters<typeof assignTool>[1]
const SCHEDULE = { list: async () => [], add: async () => { throw new Error('unused') }, remove: async () => false }

describe('the merge turn and the team tools, measured at today\'s state', () => {
  it('the two merge turns carry two different rule texts, and the hand-back JSON carries a third, as its note', () => {
    const inContext = contextText({ handedBack: handBacks(parts) }), inReport = continuationPrompt(task, 'report')
    const contextRule = inContext.split('\n')[0]!, reportRule = inReport.split('\n')[0]!
    expect(contextRule).toBe('Your teammates handed back their parts of this job. Write the one result for the person from what they handed back, as its note says.')
    expect(reportRule).not.toBe(contextRule)
    expect(reportRule.length).toBe(178)
    const back = JSON.parse(handBacks(parts)) as { reports: { state: string }[]; note: string }
    expect(back.note.length).toBe(283)
    expect(back.reports.map(one => one.state)).toEqual(['done', 'working'])
  })

  it('assign, steer and schedule carry procedure and Korean in their descriptions', () => {
    const assign = assignTool({} as VaultPaths, host, () => undefined), steer = steerTool({} as VaultPaths, host, () => undefined)
    expect(assign.description.length).toBe(880)
    expect(assign.description).toMatch(/\p{Script=Hangul}/u)
    expect(steer.description.length).toBe(256)
    const duty = scheduleTool({ ...SCHEDULE, duty: true, watchable: ['notifications'] }), plain = scheduleTool(SCHEDULE)
    expect(duty.description.length).toBeGreaterThan(500)
    expect(plain.description.length).toBe(193)
    expect(duty.closes?.({ action: 'add' })).toBe(true)
  })

  it('a message with team words and one without build the same turn around the task: no host reader chooses a team text', () => {
    const turn = (task: string) => promptFor('work', { task, flags: { desktop: false, workflow: false, browser: false, planned: false, pageSteps: false } }).prompt.replace(`Task: ${task}`, '')
    expect(turn('도윤이랑 하람한테 나눠서 동네 도서관 휴관일 알아봐 줘')).toBe(turn('동네 도서관 휴관일 알아봐 줘'))
  })
})
