import { describe, expect, it } from 'vitest'
import { buildJ8 } from '../src/jobs/librarian.js'
import { JOB_TEXT } from '../src/jobs/prompts.js'
import { jobHash } from '../src/jobs/runner.js'
import type { VaultPaths } from '../src/vault.js'

describe('the journal key follows the instruction, not just the data', () => {
  it('re-runs a job whose template changed under identical inputs', () => {
    const base = { kind: 'J8' as const, inputKey: '2026-07-27:abc123' }
    const before = jobHash({ ...base, instruction: 'old wording' })
    const after = jobHash({ ...base, instruction: 'new wording' })
    expect(after).not.toBe(before)
  })

  it('still skips a job that changed in neither', () => {
    const job = { kind: 'J8' as const, inputKey: '2026-07-27:abc123', instruction: 'same' }
    expect(jobHash(job)).toBe(jobHash({ ...job }))
  })

  it('keeps different inputs apart under one template', () => {
    const instruction = 'same'
    expect(jobHash({ kind: 'J8', inputKey: 'a', instruction })).not.toBe(
      jobHash({ kind: 'J8', inputKey: 'b', instruction }),
    )
  })

  it('stamps the brief job with the instruction it is about to send', () => {
    const paths = { views: '/v', notes: '/n', inbox: '/i', cache: '/c' } as unknown as VaultPaths
    const spec = buildJ8(paths, '# AGENTS', { loops: [] }, new Date('2026-07-27T00:00:00Z'))
    expect(spec.instruction).toBe(JOB_TEXT.J8)
    expect(spec.prompt).toContain(JOB_TEXT.J8)
  })
})
