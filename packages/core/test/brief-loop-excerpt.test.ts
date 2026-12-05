import { describe, expect, it } from 'vitest'
import { openLoopsForBrief } from '../src/jobs/librarian.js'
import { JOB_TEXT } from '../src/jobs/prompts.js'
import type { Note } from '../src/schema.js'

const NOW = new Date('2026-07-27T00:00:00Z')

function loop(id: string, body: string): Note {
  return {
    front: {
      id,
      type: 'note',
      status: 'current',
      supersedes: [],
      derived_from: [],
      decay: 'slow',
      timeline: 'inferred',
      open_loop: true,
      created: '2026-07-20T00:00:00.000Z',
      updated: '2026-07-20T00:00:00.000Z',
    },
    body,
  }
}

describe('what the brief gets to read about an open loop', () => {
  it('carries the note body, not just its title', () => {
    const notes = [
      loop('n-backlog', '# sample-project backlog\n\n- **PROJECT-162**: review validation rules\n- **PROJECT-124**: verify archive behavior\n'),
    ]
    const { loops } = openLoopsForBrief(notes, NOW)
    expect(loops).toHaveLength(1)
    expect(loops[0]!.excerpt).toContain('PROJECT-162')
    expect(loops[0]!.excerpt).toContain('PROJECT-124')
    expect(loops[0]!.excerpt).not.toContain('# sample-project')
  })

  it('keeps the top of a prioritised backlog when the note is long', () => {
    const body = `# 백로그\n\n1. 첫 번째 항목 — 제일 급함\n${'x'.repeat(2000)}\n99. 마지막 항목`
    const { loops } = openLoopsForBrief([loop('n-long', body)], NOW)
    expect(loops[0]!.excerpt).toContain('첫 번째 항목')
    expect(loops[0]!.excerpt.length).toBeLessThanOrEqual(420)
  })

  it('drops blank lines so the budget buys substance', () => {
    const { loops } = openLoopsForBrief([loop('n-gaps', '# T\n\n\n\n첫 줄\n\n\n\n둘째 줄')], NOW)
    expect(loops[0]!.excerpt).toBe('첫 줄\n둘째 줄')
  })

  it('reads twelve at most — the full list lives in the Today sheet', () => {
    const many = Array.from({ length: 20 }, (_, i) => loop(`n-${i}`, `# 항목 ${i}\n\n내용 ${i}`))
    expect(openLoopsForBrief(many, NOW).loops).toHaveLength(12)
  })

  it('feeds every loop through when the vault has fewer than the cap', () => {
    const seven = Array.from({ length: 7 }, (_, i) => loop(`n-${i}`, `# 항목 ${i}\n\n내용 ${i}`))
    expect(openLoopsForBrief(seven, NOW).loops).toHaveLength(7)
  })
})

describe('J8 asks for the next step, not a restatement', () => {
  it('tells the engine to draw the line from the excerpt', () => {
    expect(JOB_TEXT.J8).toContain('excerpt')
    expect(JOB_TEXT.J8).toContain('the single next action')
  })

  it('takes the step from the excerpt, not from the title', () => {
    expect(JOB_TEXT.J8).toContain('step is the single next action written in its excerpt')
    expect(JOB_TEXT.J8).not.toContain('still incomplete')
  })

  it('forbids inventing what the note does not say', () => {
    expect(JOB_TEXT.J8).toContain('When the excerpt records no next step, step says that none is recorded')
    expect(JOB_TEXT.J8).toContain('Numbers and dates come only from the excerpt')
  })

  it('requires evidence before folding work from different projects', () => {
    expect(JOB_TEXT.J8).toContain('only when their notes say they are the same work')
  })

  it('asks for an order once there are more than a few', () => {
    expect(JOB_TEXT.J8).toContain('start says in one sentence where to begin')
  })
})
