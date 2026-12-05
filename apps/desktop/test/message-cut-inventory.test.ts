import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (file: string): string => readFileSync(resolve(file), 'utf8')
const lines = (file: string, pattern: RegExp): string[] => source(file).split('\n').flatMap((text, at) => pattern.test(text) ? [`${file}:${at + 1}`] : [])
const PRODUCT = ['packages/core/src/agent-session.ts', 'packages/core/src/agent-loop.ts', 'apps/desktop/src/main/engine-claude-session.ts', 'apps/desktop/src/main/codex-native.ts', 'apps/desktop/src/main/dev-codex.ts', 'apps/desktop/src/main/answer.ts', 'apps/desktop/src/main/ipc.ts', 'apps/desktop/src/main/runner.ts', 'apps/desktop/src/main/team-runner.ts', 'apps/desktop/src/main/first-line.ts', 'apps/desktop/src/main/aside-ipc.ts', 'apps/desktop/src/main/midstream-followup.ts']

describe('where a message that comes mid-answer can erase shown words', () => {
  it('names every place that sets the drop flag, each with what it would erase', () => {
    const setters = PRODUCT.flatMap(file => lines(file, /onReset\?*\.?\(true\)|drop: true/))
    expect(setters.map(at => at.replace(/:\d+$/, ''))).toEqual([
      'packages/core/src/agent-session.ts',
      'apps/desktop/src/main/engine-claude-session.ts',
      'apps/desktop/src/main/codex-native.ts',
      'apps/desktop/src/main/ipc.ts',
      'apps/desktop/src/main/ipc.ts',
    ])
    expect(source('packages/core/src/agent-session.ts')).toMatch(/options\.onReset\?\.\(true\)\n.*\n.*lateSteer\(session\.answer/)
    expect(source('apps/desktop/src/main/engine-claude-session.ts')).toMatch(/turn\.answer = ''\n\s+turn\.onReset\?\.\(true\)/)
    expect(source('apps/desktop/src/main/codex-native.ts')).toMatch(/if \(resend && !resent && !job\.signal\?\.aborted\) \{\n.*\n\s+job\.onReset\?\.\(true\)/)
    expect(source('apps/desktop/src/main/codex-native.ts')).toContain("resend: true as const } : {})")
    expect(source('apps/desktop/src/main/codex-native.ts')).not.toMatch(/resend[^\n]*firstAt/)
    expect(source('apps/desktop/src/main/ipc.ts')).toContain("hide: () => broadcast({ type: 'chat:token', channel, text: '', reset: true, drop: true })")
    expect(source('apps/desktop/src/main/first-line.ts')).toContain("if (turn?.shown && turn.carried) { turn.carried = false; log({ channel, outcome: 'replaced' }); turn.hide?.() }")
  })

  it('shows the written answer is put back into a prompt and the job prompt is sent again after the answer', () => {
    expect(source('packages/core/src/agent-session.ts')).toContain('prompt: `${job.prompt}\\n\\n${lateSteer(session.answer, late, back)}`')
  })

  it('shows which runtime calls still use turn/steer', () => {
    expect(PRODUCT.flatMap(file => lines(file, /'turn\/steer'/)).map(at => at.replace(/:\d+$/, ''))).toEqual(['apps/desktop/src/main/codex-native.ts', 'apps/desktop/src/main/dev-codex.ts'])
  })

  it('shows a message taken mid-work never reaches the first-line call', () => {
    const answer = source('apps/desktop/src/main/answer.ts')
    expect(answer.match(/beginFirstLine\(/g)).toHaveLength(1)
    expect(answer).toMatch(/const steer = takeSteer && \(\(\): string\[\] => \{ const words = takeSteer\(\); heard\.push\(\.\.\.words\); return words \}\)/)
    for (const file of ['apps/desktop/src/main/aside-ipc.ts', 'apps/desktop/src/main/midstream-followup.ts']) expect(source(file)).not.toContain('FirstLine')
  })

  it('shows the Claude runtime is started without its own process group', () => {
    expect(source('apps/desktop/src/main/engine-claude-session.ts')).toContain('spawnClaudeCodeProcess: spawnRuntime,')
    expect(source('apps/desktop/src/main/dev-rpc.ts')).toContain('killTree: true')
  })
})
