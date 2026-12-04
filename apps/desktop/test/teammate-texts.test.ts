import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { rm } from 'node:fs/promises'
import { SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { appWorld, freezeDate, helperJob, scratchRoot, teamJobs, type EngineId } from './app-jobs.js'
import type { ToolSessionJob } from 'core'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const ENGINES = ['claude', 'codex'] as const
const seen: Record<EngineId, { reading: ToolSessionJob; writer: ToolSessionJob; helper: ToolSessionJob }> = {} as never
const scratch: string[] = []

beforeAll(async () => {
  freezeDate()
  for (const engine of ENGINES) {
    const root = await scratchRoot('teammate-texts')
    scratch.push(root)
    const team = await teamJobs(await appWorld(engine, root))
    seen[engine] = { reading: team.reading, writer: team.writer, helper: await helperJob(engine, `${root}-helper`, '세탁소 영업시간') }
  }
}, 120_000)
afterAll(async () => { vi.useRealTimers(); await Promise.all(scratch.splice(0).flatMap(dir => [rm(dir, { recursive: true, force: true }), rm(`${dir}-helper`, { recursive: true, force: true })])) })

describe('what a teammate, a writer and a helper read, measured at today\'s state', () => {
  it('each gets the lead\'s speak block about answering the person in its system', () => {
    for (const engine of ENGINES) for (const job of Object.values(seen[engine])) expect(job.system).toContain(SPEAK_RULE)
  })

  it('a teammate is named twice in its turn, once by the member line and once by the team note, and the system names nobody', () => {
    for (const engine of ENGINES) {
      const { reading, writer } = seen[engine]
      expect(reading.prompt).toContain('You are "Haneul", one teammate')
      expect(reading.prompt).toContain('You are Haneul, research, one of the agents')
      expect(writer.prompt).toContain('You are Bora, copy, one of the agents')
      expect(reading.system).not.toContain('Haneul')
    }
  })

  it('today\'s sizes: system and turn, the same on both engines', () => {
    const sizes = (engine: EngineId) => Object.fromEntries(Object.entries(seen[engine]).map(([name, job]) => [name, [job.system.length, job.prompt.length]]))
    expect(sizes('claude')).toEqual({ reading: [1433, 1143], writer: [1158, 1268], helper: [1433, 311] })
    expect(sizes('codex')).toEqual(sizes('claude'))
  })
})
