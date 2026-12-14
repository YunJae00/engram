import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { within } from './helpers/fake-clock.js'
import { handBackTool } from '../../../packages/core/src/team-hire-tools.js'
import { openWorld, worldTools } from '../src/main/answer.js'
import { teamRunner } from '../src/main/team-runner.js'
import { appWorld, recorder, scratchRoot } from './app-jobs.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const FACTS = ['ask_peer', 'ask_person', 'assign', 'connect', 'friend', 'hand_back', 'keep_how_to', 'keep_in_mind', 'preferences', 'schedule', 'standing_approvals', 'steer', 'stop', 'team', 'teammate_settings']

it('the tools whose whole result the host writes are exactly the pinned list, over the full app menu, the runner menu and the teammate\'s hand-back', within(60_000, async () => {
  const root = await scratchRoot('outside-facts')
  const app = await appWorld('claude', root)
  const appMenu = await app.toolSet({ channel: app.channel, native: undefined, attachments: { context: '', paths: [], evidencePaths: [], tools: [] }, primary: true })
  const world = await openWorld(join(root, 'runner'), recorder('claude', []))
  world.team = teamRunner({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined })
  const runnerMenu = worldTools(world, '막배 시간 알려줘')
  const hand = handBackTool({ role: '다온' } as never, () => 60, () => undefined, () => new Set())
  const facts = [...new Set([...appMenu, ...runnerMenu, hand].filter(tool => tool.facts).map(tool => tool.name))].sort()
  expect(facts).toEqual(FACTS)
  expect(runnerMenu.some(tool => tool.name === 'assign')).toBe(true)
  expect(appMenu.filter(tool => !tool.facts).map(tool => tool.name)).toEqual(expect.arrayContaining(['search_web', 'open_page', 'file_read', 'notifications', 'desk_activity', 'search_chats', 'file_move', 'app_read', 'use_connector']))
}))
