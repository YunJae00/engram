import { expect, it } from 'vitest'
import { sessionShape } from '../src/agent-session-shape.js'
import { promptParts, SPEAK_RULE, type SessionFlags } from '../src/prompt.js'
import type { Engine, NativeTools } from '../src/engine/types.js'

const DOC_TOOLS = ['file_read_package', 'file_edit_package', 'file_move'].map(name => ({ name, description: name, argsSchema: {}, run: async () => '' }))
it('tells a comet with its own tools where the workspace is and how files there and document files are read, moved and changed', () => {
  const native = (more: Partial<NativeTools> = {}): NativeTools => ({ cwd: '/vault/workspace/tasks/bot-1', readRoots: [], decide: async () => ({ behavior: 'allow' }), ...more })
  const rules = (options: Parameters<typeof sessionShape>[1]) => sessionShape({ engine: { id: 'claude' } as Engine, tools: DOC_TOOLS }, options).system
  const inside = rules({ native: native({ workspace: '/vault/workspace' }) })
  const flags: SessionFlags = { desktop: false, workflow: false, browser: false, planned: false, pageSteps: false, native: native({ workspace: '/vault/workspace' }), tools: DOC_TOOLS.map(tool => tool.name) }
  const parts = promptParts(flags)
  expect(inside).toContain(parts.canDo)
  expect(parts.canDo).not.toBe(promptParts({ ...flags, native: native() }).canDo)
  expect(parts.canDo).toContain('/vault/workspace/tasks/bot-1')
  expect(inside).toContain('Commands are not sandboxed: touch only what this request needs.')
  for (const [commands, line] of [['sandboxed', 'Commands run sandboxed to that folder with no network.'], ['sandboxed-ask', 'Commands run sandboxed to that folder with no network.'], ['open', 'Commands are not sandboxed']] as const) expect(promptParts({ ...flags, native: native({ commands }) }).canDo).toContain(line)
  expect(promptParts({ ...flags, native: native({ mode: 'each' }) }).canDo).toContain('The person approves each command; a declined one is not retried.')
  expect(promptParts({ ...flags, native: native({ mode: 'auto' }) }).canDo).not.toContain('approves')
  expect(inside).toContain(parts.gates)
  expect(inside).toContain('the app asks them first, so never ask in words')
  expect(inside).toContain(SPEAK_RULE)
  for (const tool of DOC_TOOLS) expect(inside).not.toContain(tool.name)
  for (const part of ['instead of searching for it, without asking', 'which needs no approval', 'use your own Edit on its full path', 'under its own file name', 'whether to make a copy', 'the application is never started for them', 'its receipt is that readback']) expect(inside).not.toContain(part)
  expect(rules({ native: native() })).not.toContain('workspace folder is')
  expect(rules({})).not.toContain('file_move')
  expect(rules({ native: native({ workspace: '/vault/workspace', mode: 'plan' }) })).not.toContain('file_move')
})
