import { describe, expect, it } from 'vitest'
import { cleanOptions, formatAsk, parseAsk } from '../src/ask.js'
import { conversation } from '../src/agent-history.js'

const askText = (question: string, options?: string[]): string => conversation([{ role: 'assistant', text: question, ...(options ? { options } : {}) }]).at(-1)!.replace(/^You: /, '')

describe('cleanOptions', () => {
  it('keeps every short distinct way forward, however many', () => {
    expect(cleanOptions(['Staging', 'Production', 'staging ', 'Both', 'Neither', 'Extra'])).toEqual(['Staging', 'Production', 'Both', 'Neither', 'Extra'])
  })
  it('keeps every short option the model gave, whatever its words, drops junk, and gives up below two', () => {
    expect(cleanOptions(['Cancel', 'Do it yourself', 'Staging'])).toEqual(['Cancel', 'Do it yourself', 'Staging'])
    expect(cleanOptions(['취소', '나중에', '포털', '메일'])).toEqual(['취소', '나중에', '포털', '메일'])
    expect(cleanOptions('Staging')).toEqual([])
    expect(cleanOptions([42, 'a'.repeat(41), 'Fine', 'Also fine'])).toEqual(['Fine', 'Also fine'])
  })
})

describe('formatAsk / parseAsk', () => {
  it('round-trips a question with choices', () => {
    const text = formatAsk('Which one?', ['Staging', 'Production'])
    expect(parseAsk(text)).toEqual({ question: 'Which one?', options: ['Staging', 'Production'] })
  })
  it('reads a bare question as free text', () => {
    expect(parseAsk('ASK: 어떤 걸 말씀하시는 건가요?')).toEqual({ question: '어떤 걸 말씀하시는 건가요?', options: [] })
    expect(parseAsk('nothing in the vault')).toBeNull()
    expect(parseAsk('ASK: Which?\nOPTIONS: not json')).toEqual({ question: 'Which?', options: [] })
  })
  it('preserves complete multiline questions and literal metadata-looking lines', () => {
    const question = 'Today is empty.\n\n1) Draft items\n2) Enter actual hours\nOPTIONS: this is part of the question\n\nWhich option?'
    expect(parseAsk(formatAsk(question, ['Draft', 'Actual hours']))).toEqual({ question, options: ['Draft', 'Actual hours'] })
    expect(parseAsk('ASK: First line\n\nSecond line?')).toEqual({ question: 'First line\n\nSecond line?', options: [] })
    expect(parseAsk('ASK: First line\nSecond line?\nOPTIONS: ["A", "B"]')).toEqual({ question: 'First line\nSecond line?', options: ['A', 'B'] })
  })
  it('repairs double-escaped paragraph breaks in new and saved questions', () => {
    const question = String.raw`Today is empty.\n\n1) Draft items\n\nWhich option?`
    const expected = { question: 'Today is empty.\n\n1) Draft items\n\nWhich option?', options: [] }
    expect(parseAsk(formatAsk(question, []))).toEqual(expected)
    expect(parseAsk(`ASK: ${question}`)).toEqual(expected)
  })
})

describe('a stored question as the model reads it', () => {
  it('puts the ways forward under the question as plain lines', () => {
    expect(askText('어느 쪽으로 할까요?', ['포털', '메일'])).toBe('어느 쪽으로 할까요?\n\n- 포털\n- 메일')
  })
  it('does not repeat a way forward the question already names, and leaves a plain question alone', () => {
    expect(askText('Staging or Production?', ['staging', 'Production'])).toBe('Staging or Production?')
    expect(askText('포털로 할까요?', ['포털', '메일'])).toBe('포털로 할까요?\n\n- 메일')
    expect(askText('언제로 할까요?')).toBe('언제로 할까요?')
  })
})
