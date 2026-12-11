import { describe, expect, it } from 'vitest'
import { contextText, HANDED_BACK, promptFor } from '../src/prompt.js'
import { ANSWER_NOW } from '../src/agent-session.js'
import { APP_TURN, continuationPrompt, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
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

describe('the merge turn and the team tools: one result text in both merge turns, facts in the hand-back, final descriptions', () => {
  it('every turn the app starts by itself tells the lead, right under its instruction, to reply in the language the person writes in, not the note\'s', () => {
    for (const reason of ['limit', 'restart', 'answer', 'approved', 'report'] as const) for (const detail of ['', 'They approved the second press.']) {
      const lines = continuationPrompt(task, reason, detail).split('\n')
      expect(lines[1], reason).toBe(APP_TURN)
      expect(lines.filter(line => line === APP_TURN), reason).toHaveLength(1)
    }
    expect(APP_TURN).toBe('The app wrote this; reply in the language the person writes in.')
  })

  it('a turn the app starts by itself describes what to say and never hands the lead English words to repeat: no quoted phrase, no sentence dictated in the first person', () => {
    const quoted = /(^|[\s(:])["'“‘][A-Za-z][^"'”’\n]*["'”’]/
    const dictated = /\b(say|tell|write|reply|answer)\b[^.;\n]{0,40}\bthat (you|we|i|it)('re| are| is| am)\b/i
    const texts = [APP_TURN, HANDED_BACK, ANSWER_NOW, ...(['limit', 'restart', 'answer', 'approved', 'report'] as const).map(reason => continuationPrompt(task, reason))]
    for (const text of texts) {
      expect(text).not.toMatch(quoted)
      expect(text).not.toMatch(dictated)
    }
    expect('Say in one short sentence that you are back on it').toMatch(dictated)
    expect('Reply with "On it" first').toMatch(quoted)
  })

  it('both merge turns open with the one constant, and the hand-back JSON carries no note and plain states', () => {
    const inContext = contextText({ handedBack: handBacks(parts) }), inReport = continuationPrompt(task, 'report')
    expect(inContext.split('\n')[0]).toBe(HANDED_BACK)
    expect(inReport.split('\n')[0]).toBe(HANDED_BACK)
    expect(HANDED_BACK.length).toBe(345)
    expect(HANDED_BACK).toContain('not how it was made. Send it as one message with no blank line: the answer first')
    const back = JSON.parse(handBacks(parts)) as { reports: { state: string }[]; note?: string }
    expect(back.note).toBeUndefined()
    expect(back.reports.map(one => one.state)).toEqual(['done', 'still working'])
    expect(JSON.parse(handBacks([part('m3', '소라', { topic: '축제', state: 'failed', result: 'Failed: it ended without an answer.' })])).reports[0].state).toBe('ended without a result: it hit an error; nobody is working on it')
    expect(inReport).toContain('겨울 시립 전시와 공연 일정, 날짜와 링크')
  })

  it('assign, steer and schedule say what one call does and returns, at most 220, with no Korean and no other tool\'s name; schedule ends no turn', () => {
    const assign = assignTool({} as VaultPaths, host, () => undefined), steer = steerTool({} as VaultPaths, host, () => undefined)
    const duty = scheduleTool({ ...SCHEDULE, watchable: ['notifications'] }), plain = scheduleTool(SCHEDULE)
    expect([assign, steer, duty, plain].map(tool => tool.description.length)).toEqual([218, 194, 194, 194])
    for (const tool of [assign, steer, duty]) expect(tool.description).not.toMatch(/\p{Script=Hangul}|\b(?:assign|steer|schedule|stop)\b/u)
    expect(duty.closes).toBeUndefined()
    const args = assign.argsSchema as { properties: { ask: { description: string }; parts: { items: { properties: Record<string, { description: string }> } }; then: { properties: { after: { description: string } } } } }
    expect([args.properties.ask.description, ...['who', 'brief', 'want', 'period', 'make'].map(name => args.properties.parts.items.properties[name]!.description), args.properties.then.properties.after.description]).toEqual([
      'The ask card: what was asked, count, period and every constraint, in the person\'s words.',
      'A teammate\'s name exactly as on the team; empty for an unnamed helper.',
      'This part only, at most 3 lines.',
      'The count, when the ask counts.',
      'Dates the items must fall in, from and to as YYYY-MM-DD.',
      'True only to make or change a file or act on a page.',
      'Whose part hands over; the first when left out.',
    ])
  })

  it('a message with team words and one without build the same turn around the task: no host reader chooses a team text', () => {
    const turn = (task: string) => promptFor({ task, flags: { desktop: false } }).prompt.replace(`Task: ${task}`, '')
    expect(turn('도윤이랑 하람한테 나눠서 동네 도서관 휴관일 알아봐 줘')).toBe(turn('동네 도서관 휴관일 알아봐 줘'))
  })
})
