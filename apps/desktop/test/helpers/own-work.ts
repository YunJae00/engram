import { vi } from 'vitest'
import { createTask, engineCwd, listTasks, transitionJob, updateTask, type AgentTool, type TeamMember } from 'core'
import { makePart, placeOfWorld, type World } from '../../src/main/answer.js'
import { teamRunner, type TurnKit } from '../../src/main/team-runner.js'

export async function ownWork(world: World, message: string, tools: AgentTool[] = []) {
  const team = world.team ??= teamRunner({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined })
  const task = await createTask(world.paths, message, world.botId)
  await updateTask(world.paths, task.id, one => { Object.assign(one, transitionJob(one, { type: 'state', state: 'running' })) })
  const kit: TurnKit = { engine: world.engine, workdir: engineCwd(world.paths), guided: false, said: () => message, toolsFor: async () => tools, make: job => makePart(world, message, job, tools) }
  const build = team.tools(placeOfWorld(world).channel, kit, () => undefined).find(one => one.name === 'build')!
  const parts = async (): Promise<TeamMember[]> => (await listTasks(world.paths)).find(one => one.id === task.id)?.team?.members.filter(m => m.own) ?? []
  const part = (): Promise<TeamMember> => vi.waitFor(async () => {
    const [m] = await parts()
    if (!m || m.state === 'hired' || m.state === 'working') throw new Error('the own part is still working')
    return m
  })
  return { build, part, parts, task }
}
