import { describe, expect, it } from 'vitest'
import { buildJ8 } from '../src/jobs/librarian.js'
import { JOB_TEXT } from '../src/jobs/prompts.js'
import type { VaultPaths } from '../src/vault.js'

describe('the brief lists work, not the notes it came from', () => {
  it('merges one job that is spread across several notes', () => {
    expect(JOB_TEXT.J8).toContain('todo has one line per piece of work')
    expect(JOB_TEXT.J8).toContain('loops become one line only when their notes say they are the same work')
    expect(JOB_TEXT.J8).toContain('what they have to do, never what was filed')
  })

  it('still leaves exactly one startable action on the line', () => {
    expect(JOB_TEXT.J8).toContain('step is the single next action')
    expect(JOB_TEXT.J8).toContain('a prerequisite first')
  })

  it('labels the line with the job, not the note title it was copied from', () => {
    expect(JOB_TEXT.J8).toContain('label is a short name for the work')
    expect(JOB_TEXT.J8).not.toContain('<title from loops>')
    expect(JOB_TEXT.J8).not.toContain('<')
  })
})

describe('the brief gives instructions, not a status report', () => {
  it('demands actions rather than descriptions of finished work', () => {
    expect(JOB_TEXT.J8).toContain('the single next action written in its excerpt')
    expect(JOB_TEXT.J8).not.toContain('what was filed:')
  })

  it('rejects lines that merely restate the title', () => {
    expect(JOB_TEXT.J8).toContain('written in its excerpt')
    for (const banned of ['still incomplete', 'needs review']) {
      expect(JOB_TEXT.J8).not.toContain(banned)
    }
  })
})

describe('the brief speaks the language of the vault', () => {
  it('leaves the section headings to the host and asks for the content in the notes language', () => {
    expect(JOB_TEXT.J8).not.toContain('## ')
    expect(buildJ8({} as VaultPaths, '', {}, new Date('2026-07-06T00:00:00Z')).prompt).toContain('in the language of the notes')
  })
})
