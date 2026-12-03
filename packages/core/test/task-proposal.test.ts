import { describe, expect, it } from 'vitest'
import { promptFor, SPEAK_RULE } from '../src/prompt.js'

describe('the button a finished job proposes', () => {
  it('is gone: no prompt asks a model to write one and no reader parses one', async () => {
    expect(Object.keys(await import('../src/task-proposal.js'))).toEqual(['scriptLanguage'])
  })
})

describe('which language the answer comes back in', () => {
  it('is set by the speak block, not by a line that names the ask\'s script', () => {
    for (const task of ['오늘 뉴스 세 개만 읽어줘', 'read me the top three stories', '今日のニュースを三つ読んで'])
      expect(promptFor('work', { task, flags: { desktop: false, workflow: false, browser: false, planned: false, pageSteps: false } }).prompt).not.toMatch(/Write your answer in/)
    expect(SPEAK_RULE.startsWith('Speak in their language')).toBe(true)
  })
})
