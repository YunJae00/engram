import { describe, expect, it } from 'vitest'
import { NAME_CHARS, parseProposal, proposalPrompt } from '../src/task-proposal.js'
import { promptFor, SPEAK_RULE } from '../src/prompt.js'

describe('the button a finished job proposes', () => {
  it('reads the three lines, quotes and all', () => {
    const kept = parseProposal('NAME: "Morning headlines"\nGOAL: Read the top stories and summarise them\nDOES: Reads the front page and writes a short summary')
    expect(kept).toEqual({
      name: 'Morning headlines',
      goal: 'Read the top stories and summarise them',
      does: 'Reads the front page and writes a short summary',
    })
  })

  it('keeps nothing when the job is not worth repeating', () => {
    expect(parseProposal('NONE')).toBeNull()
    expect(parseProposal('  none  ')).toBeNull()
  })

  it('keeps nothing from an answer that is only prose', () => {
    expect(parseProposal('Sure, I could make a button for that if you like!')).toBeNull()
  })

  it('falls back to the goal when the model skipped the last line', () => {
    const kept = parseProposal('NAME: Morning news\nGOAL: Read the top five stories and summarise them')
    expect(kept?.does).toBe('Read the top five stories and summarise them')
  })

  it('cuts a label that would not fit in a row of buttons', () => {
    const kept = parseProposal(`NAME: ${'x'.repeat(80)}\nGOAL: something repeatable`)
    expect(kept?.name.length).toBe(NAME_CHARS)
  })

  it('asks for the work, never for the words that were typed', () => {
    const prompt = proposalPrompt({ user: 'go in here and check', answer: 'It is a status page.', steps: ['open_page: https://example.test'] })
    expect(prompt).toContain('naming the WORK')
    expect(prompt).toContain('open_page: https://example.test')
    expect(prompt).toContain('language the person wrote in')
  })
})

describe('which language the answer comes back in', () => {
  it('is set by the speak block, not by a line that names the ask\'s script', () => {
    for (const task of ['오늘 뉴스 세 개만 읽어줘', 'read me the top three stories', '今日のニュースを三つ読んで'])
      expect(promptFor('work', { task, flags: { desktop: false, workflow: false, browser: false, planned: false, pageSteps: false } }).prompt).not.toMatch(/Write your answer in/)
    expect(SPEAK_RULE.startsWith('Speak in their language')).toBe(true)
  })
})
