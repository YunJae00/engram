import { listTasks, type TeamMember, type VaultPaths } from 'core'
import type { teamRunner, TurnKit } from '../src/main/team-runner.js'

export async function assigned(paths: VaultPaths, team: ReturnType<typeof teamRunner>, kit: TurnKit, id: string, parts: Record<string, unknown>[], ask = 'parts', channel = 'bot-b1'): Promise<TeamMember[]> {
  const told = new Promise<void>(resolve => { team.reportTo(() => { resolve() }) })
  await team.tools(channel, kit, () => undefined).find(t => t.name === 'assign')!.run({ ask, parts }, { task: '' })
  await told
  return (await listTasks(paths)).find(t => t.id === id)!.team!.members
}
