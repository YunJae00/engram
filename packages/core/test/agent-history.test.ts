import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { conversation, modelThread } from '../src/agent-history.js'
import { withoutReplies } from '../src/index.js'

it('carries earlier answers whole while there is room, newest first', () => {
  const found = 'The leave balance is on PageOne → Workday → Time Off: 15 days left. '.repeat(10)
  const history = [
    { role: 'user' as const, text: 'How many leave days do I have left?' },
    { role: 'assistant' as const, text: found },
    ...Array.from({ length: 8 }, (_, at) => ({ role: (at % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `turn ${at}` })),
  ]
  const lines = conversation(history).join('\n')
  expect(lines).toContain(`You: ${found.slice(0, 2_000)}`)
  expect(lines).not.toContain('Earlier requests in this conversation')
})

it('keeps the latest four turns and sends older ones as requests when the room runs out', () => {
  const long = 'x'.repeat(15_000)
  const history = Array.from({ length: 10 }, (_, at) => ({ role: (at % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `${at} ${long}` }))
  const lines = conversation(history)
  const recent = lines.at(-1)!.split('\n').filter(line => /^(User|You):/.test(line))
  expect(recent.length).toBeGreaterThanOrEqual(4)
  expect(recent.at(-1)).toMatch(/^You: 9 /)
  expect(lines.join('\n')).toContain('Earlier requests in this conversation')
  expect(lines.join('\n')).toContain('User: 0 ')
})

it('retains a verified URL and total beyond the former assistant cutoff', () => {
  const text = 'explanation '.repeat(500) + '\nVerified total 393: https://example.test/report'
  expect(conversation([{ role: 'assistant', text }]).join('\n')).toContain('Verified total 393: https://example.test/report')
})

it('keeps the observation time in conversation history', () => {
  expect(conversation([{ role: 'user', text: 'Read Claude', at: '2026-11-02T10:28:08.000Z' }]).join('\n')).toContain('[2026-11-02 10:28Z] User: Read Claude')
})

const invented = '다음 회의 날짜는 11월 14일이야'
const asked = `메모에 기한이 없어요.\n\n다음 회의 날짜를 알고 계신가요?\n\n\`\`\`replies\n${invented}\n기한 아직 모름\n\`\`\``

it('leaves suggested replies out of recent assistant turns', () => {
  const text = conversation([{ role: 'user', text: '기한도 같이 넣어줘' }, { role: 'assistant', text: asked }]).join('\n')
  expect(text).toContain('다음 회의 날짜를 알고 계신가요?')
  expect(text).not.toContain('```replies')
  expect(text).not.toContain('11월 14일')
})

it('leaves suggested replies out of earlier assistant turns', () => {
  const long = 'x'.repeat(15_000)
  const history = [
    { role: 'user' as const, text: '기한도 같이 넣어줘' },
    { role: 'assistant' as const, text: asked },
    ...Array.from({ length: 5 }, (_, at) => ({ role: (at % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `${at} ${long}` })),
  ]
  const text = conversation(history).join('\n')
  expect(text).toContain('Earlier requests in this conversation')
  expect(text).toContain('다음 회의 날짜를 알고 계신가요?')
  expect(text).not.toContain('```replies')
  expect(text).not.toContain('11월 14일')
})

it('strips an unclosed replies block', () => {
  const text = conversation([{ role: 'assistant', text: `정리했어요.\n\`\`\`replies\n${invented}` }]).join('\n')
  expect(text).toContain('You: 정리했어요.')
  expect(text).not.toContain('11월 14일')
})

it('keeps a clicked chip as the person\'s own words', () => {
  expect(conversation([{ role: 'user', text: invented }]).join('\n')).toContain(`User: ${invented}`)
})

it('strips every replies block from a text, closed or not', () => {
  expect(withoutReplies('A\n```replies\nx\n```\nB\n```replies\ny\n```')).toBe('A\nB')
  expect(withoutReplies('A\n```replies\nx\n```\nB\n```replies\ny')).toBe('A\nB')
  expect(withoutReplies('A\n```ts\nconst x = 1\n```')).toBe('A\n```ts\nconst x = 1\n```')
})

it('strips many replies blocks in one pass without exhausting memory', () => {
  const text = 'line\n```replies\nchip\n```\n'.repeat(10_000)
  expect(withoutReplies(text)).toBe(Array(10_000).fill('line').join('\n'))
})

it('builds one ordered model thread for plain, picked, typed, restarted, second-ask, internal and steering turns', () => {
  const question = (text: string) => ({ role: 'assistant' as const, text, question: true })
  const user = (text: string, askAnswer?: 'picked' | 'typed') => ({ role: 'user' as const, text, ...(askAnswer ? { askAnswer } : {}) })
  const cases = [
    { stored: [user('maple request'), { role: 'assistant' as const, text: 'maple reply' }], current: user('cedar follow-up') },
    { stored: [question('Which shelf?')], current: user('Upper shelf', 'picked') },
    { stored: [question('Which time?')], current: user('After lunch', 'typed') },
    { stored: [question('Which path?')], current: user('Riverside', 'typed') },
    { stored: [question('Which box?'), user('Blue box', 'picked'), { role: 'assistant' as const, text: 'Blue box noted' }, question('Which label?')], current: user('Round label', 'typed') },
    { stored: [user('Inspect the notes')], current: user('Continue the saved work') },
    { stored: [user('Inspect the notes'), user('Add the appendix')], current: user('Use the shorter title') },
  ]
  for (const { stored, current } of cases) {
    const thread = modelThread(stored, current)
    const prompt = [...conversation(thread.history), `Task: ${thread.task}`].join('\n')
    const words = current.text
    expect(prompt.split(words)).toHaveLength(2)
    expect(thread.history.map(turn => turn.text)).toEqual(stored.map(turn => turn.text))
    expect(prompt.indexOf(stored[0]!.text)).toBeLessThan(prompt.indexOf(words))
    expect(() => modelThread([...stored, current], current)).toThrow('already in stored history')
  }
})

it('routes desktop and fresh-session thread assembly through modelThread', () => {
  const desktop = readFileSync(new URL('../../../apps/desktop/src/main/answer.ts', import.meta.url), 'utf8')
  const session = readFileSync(new URL('../src/agent-session.ts', import.meta.url), 'utf8')
  expect(desktop).toContain('modelThread(world.history.filter(')
  expect(desktop).not.toMatch(/historyFor\(|historyFor,|askAnswer \? \[asked\]/)
  expect(session).toContain('modelThread([...options.history ?? []')
  expect(session).not.toMatch(/history: \[\.\.\.options.history/)
})
