import { describe, expect, it } from 'vitest'
import { HANDED_BACK, promptFor } from '../src/prompt.js'
import { RESULT_TABLE } from '../src/job-ledger.js'
import { ANSWER_NOW } from '../src/agent-session.js'
import { appTurn, continuationPrompt, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { assignTool, steerTool } from '../src/company-tools.js'
import { scheduleTool } from '../src/schedule-tools.js'
import type { VaultPaths } from '../src/vault.js'

const part = (id: string, role: string, rest: Partial<TeamMember>): TeamMember => ({ id, parentId: null, depth: 1, role, brief: `${role} part`, botId: `bot-${id}`, background: true, state: 'done', sessionKey: id, hiredAt: '', ...rest })
const parts = [
  part('m1', '하람', { title: '전시', result: '시립미술관 겨울 기획전은 1월 9일에 열려요. https://museum.example/winter', sources: ['https://museum.example/winter'], review: { ok: true, note: 'auto' } }),
  part('m2', '이든', { title: '공연', state: 'working' }),
]
const task = { id: 't1', goal: '이번 겨울 시립 전시랑 공연 일정 모아줘', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { ask: '겨울 시립 전시와 공연 일정, 날짜와 링크', members: parts, hires: 2, maxHires: 8, maxDepth: 2, big: false } } as unknown as DelegatedTask
const host = {} as Parameters<typeof assignTool>[1]
const SCHEDULE = { list: async () => [], add: async () => { throw new Error('unused') }, remove: async () => false, change: async () => false }

describe('the merge turn and the team tools: one result text in both merge turns, facts in the hand-back, final descriptions', () => {
  it('every turn the app starts by itself tells the lead, right under its instruction, to reply in the language the person writes in, not the note\'s', () => {
    for (const reason of ['limit', 'restart', 'answer', 'approved', 'report'] as const) for (const detail of ['', 'They approved the second press.']) {
      const lines = continuationPrompt(task, reason, detail).split('\n')
      expect(lines[1], reason).toBe(appTurn(task.goal))
      expect(lines.filter(line => line === appTurn(task.goal)), reason).toHaveLength(1)
    }
    expect(appTurn(task.goal)).toBe('The app wrote this; write every sentence for the person in Korean, whatever language the results are in.')
    expect(appTurn('Gather the winter exhibition dates')).toContain(' in English, ')
    expect(appTurn('')).toContain(' in their language, ')
  })

  it('a turn the app starts by itself describes what to say and never hands the lead English words to repeat: no quoted phrase, no sentence dictated in the first person', () => {
    const quoted = /(^|[\s(:])["'“‘][A-Za-z][^"'”’\n]*["'”’]/
    const dictated = /\b(say|tell|write|reply|answer)\b[^.;\n]{0,40}\bthat (you|we|i|it)('re| are| is| am)\b/i
    const texts = [appTurn(task.goal), HANDED_BACK, ANSWER_NOW, ...(['limit', 'restart', 'answer', 'approved', 'report'] as const).map(reason => continuationPrompt(task, reason))]
    for (const text of texts) {
      expect(text).not.toMatch(quoted)
      expect(text).not.toMatch(dictated)
    }
    expect('Say in one short sentence that you are back on it').toMatch(dictated)
    expect('Reply with "On it" first').toMatch(quoted)
  })

  it('the merge turn opens with the one constant, and its result card says each part\'s state plainly', () => {
    const inReport = continuationPrompt(task, 'report')
    expect(inReport.split('\n')[0]).toBe(`${HANDED_BACK} ${RESULT_TABLE}`)
    expect(`${HANDED_BACK} ${RESULT_TABLE}`.length).toBe(330)
    expect(HANDED_BACK).toContain('not how it was made. Send it as one message with no blank line: the answer first')
    expect(inReport.split('\n').filter(line => line.startsWith('- '))).toEqual(['- 하람 (전시) [done]:', '- 이든 (공연) [still working]'])
    const failed = continuationPrompt({ ...task, team: { ...task.team!, members: [part('m3', '소라', { title: '축제', state: 'failed', result: 'Failed: it ended without an answer.' })] } }, 'report')
    expect(failed.split('\n').filter(line => line.startsWith('- '))).toEqual(['- 소라 (축제) [ended without a result: it hit an error; nobody is working on it]:'])
    expect(inReport).toContain('겨울 시립 전시와 공연 일정, 날짜와 링크')
  })

  it('assign, steer and schedule say what one call does and returns, at most 220, with no Korean and no other tool\'s name; schedule ends no turn', () => {
    const assign = assignTool({} as VaultPaths, host, () => undefined), steer = steerTool({} as VaultPaths, host, () => undefined)
    const duty = scheduleTool({ ...SCHEDULE, watchable: ['notifications'] }), plain = scheduleTool(SCHEDULE)
    expect([assign, steer, duty, plain].map(tool => tool.description.length)).toEqual([181, 146, 178, 178])
    for (const tool of [assign, steer, duty]) expect(tool.description).not.toMatch(/\p{Script=Hangul}|\b(?:assign|steer|schedule|stop)\b/u)
    expect(duty.closes).toBeUndefined()
    const args = assign.argsSchema as { properties: { ask: { description: string }; parts: { items: { properties: Record<string, { description: string }> } }; then: { properties: { after: { description: string } } } } }
    expect([args.properties.ask.description, ...['who', 'covers', 'brief', 'want', 'period', 'make'].map(name => args.properties.parts.items.properties[name]!.description), args.properties.then.properties.after.description]).toEqual([
      'The ask card: what was asked, count, period, every constraint, in their words.',
      'A teammate; a new name makes one. Empty: helper.',
      'Its label, a few words.',
      'Leave out unless the ask lacks it.',
      'The count, when it counts.',
      'Only dated news and events, YYYY-MM-DD.',
      'True to make or change a file or act on a page.',
      'Whose part hands over; default first.',
    ])
  })

  it('a message with team words and one without build the same turn around the task: no host reader chooses a team text', () => {
    const turn = (task: string) => promptFor({ task, flags: { desktop: false } }).prompt.replace(`Task: ${task}`, '')
    expect(turn('도윤이랑 하람한테 나눠서 동네 도서관 휴관일 알아봐 줘')).toBe(turn('동네 도서관 휴관일 알아봐 줘'))
  })
})
