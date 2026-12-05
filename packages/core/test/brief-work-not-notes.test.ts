import { describe, expect, it } from 'vitest'
import { JOB_TEXT } from '../src/jobs/prompts.js'

describe('the brief lists work, not the notes it came from', () => {
  it('merges one job that is spread across several notes', () => {
    expect(JOB_TEXT.J8).toContain('fold it into ONE line')
    expect(JOB_TEXT.J8).toContain('Do not mechanically emit a line per note')
    expect(JOB_TEXT.J8).toContain('a list of things to do, not a list of notes')
  })

  it('still leaves exactly one startable action on the line', () => {
    expect(JOB_TEXT.J8).toContain('exactly one startable action')
    expect(JOB_TEXT.J8).toContain('Never chain two')
    expect(JOB_TEXT.J8).toContain('write only the first one and stop')
  })

  it('labels the line with the job, not the note title it was copied from', () => {
    expect(JOB_TEXT.J8).toContain('not a copy of the note title')
    expect(JOB_TEXT.J8).not.toContain('<title from loops>')
    expect(JOB_TEXT.J8).toContain('<name of the piece of work>')
  })
})

describe('the brief gives instructions, not a status report', () => {
  it('demands actions rather than descriptions of finished work', () => {
    expect(JOB_TEXT.J8).toContain('an instruction, not a report')
    expect(JOB_TEXT.J8).toContain('end them with the action to take')
  })

  it('rejects lines that merely restate the title', () => {
    expect(JOB_TEXT.J8).toContain('Restating the title is not an answer')
    for (const banned of ['still incomplete', 'needs review']) {
      expect(JOB_TEXT.J8).toContain(banned)
    }
  })
})

describe('the brief speaks the language of the vault', () => {
  it('keeps the section headings in English but the content in the notes language', () => {
    expect(JOB_TEXT.J8).toContain('Keep the three section headings in English')
    expect(JOB_TEXT.J8).toContain('the language of the vault notes')
  })
})
