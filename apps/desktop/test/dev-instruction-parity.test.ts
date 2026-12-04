import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { DevSession } from '../src/shared/developers.js'

const seen = vi.hoisted(() => ({ claude: undefined as unknown, codex: undefined as unknown }))
vi.mock('../src/main/process-client.js', () => ({ spawnRuntime: vi.fn() }))
vi.mock('../src/main/engine-cloud.js', () => ({ codexBinary: () => 'runtime', withHelpersOnPath: () => ({}) }))
vi.mock('../src/main/claude-runtime.js', () => ({ afterFirstClaudeSession: async () => undefined, claudeSessionStarted: () => undefined, installedClaudeBinary: () => 'runtime', loadClaudeSdk: async () => ({
  query: ({ options }: { options: Record<string, unknown> }) => {
    seen.claude = (options['systemPrompt'] as { append: string }).append
    return { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }), interrupt: async () => undefined }
  },
}) }))
vi.mock('../src/main/dev-rpc.js', () => ({ DevRpc: class {
  async initialize() {}
  async send(method: string, params: Record<string, unknown>) { if (method === 'thread/start') seen.codex = params['developerInstructions']; return { thread: { id: 'owned' } } }
  close() {}
  async shutdown() {}
} }))
import { DevClaude } from '../src/main/dev-claude.js'
import { DevCodex } from '../src/main/dev-codex.js'
import { DevApprovals } from '../src/main/dev-approvals.js'

async function instructions(mode: DevSession['mode'], cwd: string): Promise<{ claude: unknown; codex: unknown }> {
  const session = (provider: DevSession['provider']): DevSession => ({ id: 'local', repoId: 'repo', provider, model: '', mode, cwd, title: 'Tidy the release notes', createdAt: 0, updatedAt: 0, state: 'idle', items: [], pending: [], usage: {} })
  const updates = { item: vi.fn(), usage: vi.fn(), finished: vi.fn() }
  seen.claude = seen.codex = undefined
  const claude = new DevClaude(session('claude'), new DevApprovals(() => undefined), updates)
  await claude.start()
  await claude.stop()
  const codex = new DevCodex(session('codex'), new DevApprovals(() => undefined), updates)
  await codex.start()
  await codex.stop()
  return { claude: seen.claude, codex: seen.codex }
}

describe('developer mode instructions on each engine', () => {
  it('both engines get the same bytes from one function: the plan line in plan mode and the workspace instruction file', async () => {
    await mkdir(resolve('tmp'), { recursive: true })
    const cwd = await mkdtemp(resolve('tmp/dev-parity-'))
    await writeFile(join(cwd, 'CLAUDE.md'), 'Keep the changelog in date order.')
    const file = 'Project instructions from CLAUDE.md:\nKeep the changelog in date order.'
    const plan = 'Plan and inspect only. Do not modify files, run mutating commands, or request write permissions.'
    expect(await instructions('plan', cwd)).toEqual({ claude: `${plan}\n\n${file}`, codex: `${plan}\n\n${file}` })
    expect(await instructions('review', cwd)).toEqual({ claude: file, codex: file })
    expect(plan).toHaveLength(96)
  })
})
