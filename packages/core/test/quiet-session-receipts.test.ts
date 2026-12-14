import { expect, it } from 'vitest'
import { runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd } from '../src/engine/types.js'

it.each([[{ landed: false }, true], [{ landed: true, exact: false }, true], [{ landed: true, exact: true }, false]] as const)('keeps an app_set receipt %o in final verification', async (receipt, incomplete) => {
  const engine: Engine = {
    id: 'mock', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }),
    run: async function* () { yield { type: 'result', text: '' } },
    runTools: async job => { await job.tools.find(tool => tool.name === 'app_set')!.run({}); return { answer: 'Finished' } },
  }
  const result = await runToolSession({ engine, workdir: 'C:/tmp' as EngineCwd, tools: [{ name: 'app_set', effect: 'act', description: 'Set', argsSchema: {}, run: async () => JSON.stringify(receipt) }] }, 'Open the draft')
  expect(!!result.incomplete).toBe(incomplete)
})

it.each(['app_set', 'app_press'])('keeps %s readback failures incomplete with a combined receipt', async tool => {
  const engine: Engine = {
    id: 'mock', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }),
    run: async function* () { yield { type: 'result', text: '' } },
    runTools: async job => { await job.tools.find(one => one.name === tool)!.run({}); return { answer: 'Finished' } },
  }
  const run = async () => JSON.stringify({ landed: true, exact: true, observationMayBeStale: true, error: 'Readback unavailable' })
  const result = await runToolSession({ engine, workdir: 'C:/tmp' as EngineCwd, tools: [{ name: tool, effect: 'read', description: 'Action', argsSchema: {}, run }] }, 'Open the draft')
  expect(result.incomplete).toBeTruthy()
})
