import { expect, it } from 'vitest'
import { navigationTools } from '../src/bot-navigation-tools.js'
import { WALL_UNREAD } from '../src/bot-page-tools.js'
import { runToolSession } from '../src/agent-session.js'
import type { BotToolDeps } from '../src/bot-tools.js'
import type { Engine, EngineCwd } from '../src/engine/types.js'

it.each([
  ['open_page', 'Read the saved report'],
  ['read_open_page', 'Read the saved report'],
  ['open_page', '저장된 보고서 읽어줘'],
  ['read_open_page', '저장된 보고서 읽어줘'],
])('a login wall reached by %s for "%s" with no card to raise is one language-free fact, and nothing is asked in words', async (name, task) => {
  const page = { url: 'https://work.example/login', text: '', title: 'Login', wall: 'login' }
  const tools = navigationTools({ courier: { fetchPage: async () => page, readOpen: async () => page }, guided: false } as unknown as BotToolDeps)
  let seen = ''
  const engine = { runTools: async job => {
    seen = String(await job.tools.find(tool => tool.name === name)!.run({ url: 'https://work.example/report' }))
    return { answer: 'Continue searching' }
  } } as Engine
  const result = await runToolSession({ engine, tools, workdir: 'tmp' as EngineCwd }, task)
  expect(seen).toContain(WALL_UNREAD)
  expect(seen).not.toMatch(/[가-힣]|ask_person/)
  expect(result.asked).toBeUndefined()
  expect(result.steps).toHaveLength(1)
})
