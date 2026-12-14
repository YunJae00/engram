import { expect, test } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { createBot, updateBot } from '../src/bots.js'
import { assignTool, steerTool, type AssignHost } from '../src/company-tools.js'
import { handOverFirst, teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

test('what the team and hand-over tools tell the lead names no tool, so no tool name is there to repeat to the person', async () => {
  const paths = await initVault(await tmpVaultRoot('tool-facts'), { git: false })
  await updateBot(paths, (await createBot(paths, { name: '등대' })).id, { primary: true })
  const host = { running: async () => [] } as unknown as AssignHost
  const names = [assignTool(paths, host, () => {}).name, steerTool(paths, host, () => {}).name, 'ask_peer', 'hand_back', 'search_web', 'open_page']
  const named = new RegExp(`\\b(?:${names.join('|')})\\b`)
  const hold = handOverFirst()
  const team = hold(teamTool(paths, () => {}))
  const fake = (name: string): AgentTool => hold({ name, effect: 'read', description: name, argsSchema: {}, run: async () => JSON.stringify({ started: [{ part: 'x' }] }) })
  const said = [
    await team.run({ add: [{ name: '물결', role: '항구 운항표 담당' }] }, { task: '' }),
    await team.run({ add: [{ name: '모래', role: '내일 오전 여객선 출항 시간 세 개 확인' }] }, { task: '' }),
    await fake('search_web').run({ query: 'ferry' }, { task: '' }),
    await fake('assign').run({ ask: 'ferry', parts: [{ brief: 'morning ferries' }] }, { task: '' }),
    hold.owed() ?? '',
    await steerTool(paths, host, () => {}).run({ add: [{ brief: 'evening ferries' }] }, { task: '' }).catch((error: Error) => error.message),
  ]
  expect(said.every(Boolean)).toBe(true)
  for (const text of said) expect(text).not.toMatch(named)
})
