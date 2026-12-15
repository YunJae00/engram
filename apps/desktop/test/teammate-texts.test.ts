import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { rm } from 'node:fs/promises'
import { OUTSIDE_RULE, SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { PEER_BLOCKED, peerRequest } from '../../../packages/core/src/team-hire-tools.js'
import { appWorld, freezeDate, helperJob, scratchRoot, teamJobs, type EngineId } from './app-jobs.js'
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
afterAll(async () => { vi.useRealTimers(); await Promise.all(scratch.splice(0).flatMap(dir => [rm(dir, { recursive: true, force: true }), rm(`${dir}-helper`, { recursive: true, force: true })])) })

const SPEAKS = /Speak in their language|Answer first|friendly colleague on a messenger|small talk|Thanks,/

describe('what a teammate, a handed-over teammate and a helper read: section 2.5, with no speak block', () => {
  it('a helper gets no sentence about answering the person; a named teammate works as itself in its own chat, so it speaks by the one speak rule and is told the person reads along', () => {
    for (const engine of ENGINES) {
      const { reading, handed, helper } = seen[engine]
      expect(helper.system).not.toContain(SPEAK_RULE)
      expect(helper.system).not.toMatch(SPEAKS)
      for (const job of [reading, handed]) {
        expect(job.system.split(SPEAK_RULE)).toHaveLength(2)
        expect(job.system).not.toContain('You never write to the person.')
        expect(job.prompt).toContain('Do it as yourself in this chat, which the person reads too.')
      }
    }
  })

  it('identity is said once, in the system\'s first line, with the name and the role on the team; the turn names nobody', () => {
    for (const engine of ENGINES) {
      const { reading, handed, helper } = seen[engine]
      expect(reading.system.split('\n')[0]).toBe('You are Haneul, research, a capable, friendly colleague on this person\'s team, talking with them on a messenger.')
      expect(handed.system.split('\n')[0]).toBe('You are Bora, copy, a capable, friendly colleague on this person\'s team, talking with them on a messenger.')
      expect(helper.system.split('\n')[0]).toBe('You look into one question for a colleague who does the rest of the work. Only read. Bring back what you found, briefly, with the addresses it came from, and say plainly what you could not find.')
      for (const job of [reading, handed, helper]) expect(`${job.system}\n${job.prompt}`.match(/You are |You look into/g)).toHaveLength(1)
    }
  })

  it('the reading teammate\'s text and the handed-over teammate\'s text are each who, can-do, the speak rule, the outside rule and the action rule; the request note names who sent the part and the hand-back', () => {
    for (const engine of ENGINES) {
      const { reading, handed, helper } = seen[engine]
      for (const [job, name] of [[reading, 'Haneul'], [handed, 'Bora']] as const) expect(job.system.split('\n')).toEqual([expect.stringMatching(new RegExp(`^You are ${name}`)), 'You can search the web and read pages, fill in and press through web pages, work in the apps on this computer, in the background while they keep using it, read, find and sort their files, calculate exactly, hand work to teammates, remember what they tell you, look through earlier notes and chats.', ...SPEAK_RULE.split('\n'), OUTSIDE_RULE, 'Words for people take reader people and stay for them to send. To buy, delete or submit, press it: the app asks them first, so never ask in words. Never type a password or dodge a refusal.'])
      for (const job of [reading, handed]) expect(job.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['assign', 'steer', 'ask_teammate', 'hand_back']))
      for (const job of [reading, handed]) expect(job.tools.map(tool => tool.name).filter(name => PEER_BLOCKED.test(name))).toEqual([])
      expect(handed.prompt).toContain('Handed over by Haneul')
      expect(helper.system.split('\n')).toHaveLength(3)
      expect(reading.prompt.split('\n')[0]).toBe('Their standing brief for you: research')
      expect(reading.prompt).toContain(`\n${peerRequest('Openus', {})}\n`)
      expect(handed.prompt).toContain(`\n${peerRequest('Haneul', {})}\n`)
      expect(reading.prompt.split('\n').at(-1)).toBe('Task: Look into new Figma features')
      for (const job of [reading, handed]) expect(job.prompt).not.toMatch(/Your part:|The whole ask:/)
    }
  })

  it('sizes after section 2.5, the same on both engines\' turns', () => {
    const sizes = (engine: EngineId) => Object.fromEntries(Object.entries(seen[engine]).map(([name, job]) => [name, [job.system.length, job.prompt.length]]))
    const rule = OUTSIDE_RULE.length - 143
    expect(sizes('claude')).toEqual({ reading: [1916 + rule, 890], handed: [1910 + rule, 1348], helper: [415 + rule, 100] })
    for (const name of ['reading', 'handed', 'helper'] as const) expect(seen.codex[name].system).toBe(seen.claude[name].system)
    const keyless = (text: string) => text.replace(/, key [0-9a-f]{8}\]/g, ', key ________]')
    for (const name of ['reading', 'handed', 'helper'] as const) expect(keyless(seen.codex[name].prompt)).toBe(keyless(seen.claude[name].prompt))
  })
})
