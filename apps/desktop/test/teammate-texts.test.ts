import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OUTSIDE_RULE, SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { roomLine } from '../../../packages/core/src/room-language.js'
import { outside } from '../../../packages/core/src/outside.js'
import { MEMBER_BLOCKED } from '../../../packages/core/src/team-hire-tools.js'
import { appWorld, freezeDate, helperJob, removeScratch, scratchRoot, teamJobs, type EngineId } from './app-jobs.js'
import type { ToolSessionJob } from 'core'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => (await import('./app-jobs.js')).mocks.selection(await original()))

const ENGINES = ['claude', 'codex'] as const
const seen: Record<EngineId, { reading: ToolSessionJob; handed: ToolSessionJob; helper: ToolSessionJob }> = {} as never
const scratch: string[] = []

beforeAll(async () => {
  freezeDate()
  for (const engine of ENGINES) {
    const root = await scratchRoot('teammate-texts')
    scratch.push(root)
    const team = await teamJobs(await appWorld(engine, root))
    seen[engine] = { reading: team.reading, handed: team.handed, helper: await helperJob(engine, `${root}-helper`, '세탁소 영업시간') }
  }
}, 120_000)
afterAll(async () => { vi.useRealTimers(); await removeScratch(...scratch.splice(0).flatMap(dir => [dir, `${dir}-helper`])) })

const SPEAKS = /Speak in their language|Answer first|friendly colleague on a messenger|small talk|Thanks,/

describe('what a teammate, a handed-over teammate and a helper read: section 2.5, with no speak block', () => {
  it('none gets a sentence about answering the person, and each is told it never writes to the person', () => {
    for (const engine of ENGINES) for (const job of Object.values(seen[engine])) {
      expect(job.system).not.toContain(SPEAK_RULE)
      expect(job.system).not.toMatch(SPEAKS)
    }
    for (const engine of ENGINES) for (const job of [seen[engine].reading, seen[engine].handed]) expect(job.system).toContain('You never write to the person.')
  })

  it('identity is said once, in the system\'s first line, with the name and the role on the team; the turn names nobody', () => {
    for (const engine of ENGINES) {
      const { reading, handed, helper } = seen[engine]
      expect(reading.system.split('\n')[0]).toBe('You are Haneul, research, on this person\'s team. A colleague who talks with the person gave you one part of a job: hand it back. You never write to the person.')
      expect(handed.system.split('\n')[0]).toBe('You are Bora, copy, on this person\'s team. A colleague who talks with the person gave you one part of a job: hand it back. You never write to the person.')
      expect(helper.system.split('\n')[0]).toBe('You look into one question for a colleague who does the rest of the work. Only read. Bring back what you found, briefly, with the addresses it came from, and say plainly what you could not find.')
      for (const job of [reading, handed, helper]) expect(`${job.system}\n${job.prompt}`.match(/You are |You look into/g)).toHaveLength(1)
    }
  })

  it('the reading teammate\'s text and the handed-over teammate\'s text are each who, can-do, the hand-back rule and the outside rule', () => {
    for (const engine of ENGINES) {
      const { reading, handed, helper } = seen[engine]
      for (const [job, name] of [[reading, 'Haneul'], [handed, 'Bora']] as const) expect(job.system.split('\n')).toEqual([expect.stringMatching(new RegExp(`^You are ${name}`)), 'You can search the web and read pages, look through earlier notes and chats.', expect.stringMatching(/^Hand back what you found/), OUTSIDE_RULE])
      expect(handed.prompt).toContain('Handed over by Haneul')
      expect(helper.system.split('\n')).toHaveLength(3)
      expect(reading.prompt).toMatch(/^They write in Korean: [^\n]+\nTask: \S+ calendar, today first: /)
      expect(reading.prompt).toContain('The whole ask:')
      for (const job of [reading, handed]) expect(job.tools.map(tool => tool.name)).toEqual(['search_memory', 'read_note', 'open_page', 'search_web', 'read_open_page', 'reveal', 'look', 'ask_person', 'search_chats', 'ask_teammate', 'hand_back'])
      for (const job of [reading, handed]) expect(job.tools.map(tool => tool.name).filter(name => MEMBER_BLOCKED.test(name))).toEqual([])
      const asks = (job: ToolSessionJob) => (job.tools.find(tool => tool.name === 'ask_teammate')!.argsSchema as { properties: { who: { enum: string[] } } }).properties.who.enum
      expect([asks(reading), asks(handed)]).toEqual([['Openus', 'Doyun', 'Bora'], ['Openus', 'Haneul', 'Doyun']])
    }
  })

  it('sizes after section 2.5, the same on both engines\' turns', () => {
    const sizes = (engine: EngineId) => Object.fromEntries(Object.entries(seen[engine]).map(([name, job]) => [name, [job.system.length, job.prompt.length]]))
    const rule = OUTSIDE_RULE.length - 143, wrapper = outside('', 'Haneul').length
    const told = roomLine('Korean').length + 1
    expect(sizes('claude')).toEqual({ reading: [720 + rule, 494 + told], handed: [714 + rule, 912 + wrapper + told], helper: [415 + rule, 100 + told] })
    for (const name of ['reading', 'handed', 'helper'] as const) expect(seen.codex[name].system).toBe(seen.claude[name].system)
    const keyless = (text: string) => text.replace(/, key [0-9a-f]{8}\]/g, ', key ________]')
    for (const name of ['reading', 'handed', 'helper'] as const) expect(keyless(seen.codex[name].prompt)).toBe(keyless(seen.claude[name].prompt))
  })
})
