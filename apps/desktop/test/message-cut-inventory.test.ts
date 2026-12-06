import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (file: string): string => readFileSync(resolve(file), 'utf8')
const lines = (file: string, pattern: RegExp): string[] => source(file).split('\n').flatMap((text, at) => pattern.test(text) ? [`${file}:${at + 1}`] : [])
const PRODUCT = ['packages/core/src/agent-session.ts', 'packages/core/src/agent-loop.ts', 'packages/core/src/engine/types.ts', 'apps/desktop/src/main/engine-claude-session.ts', 'apps/desktop/src/main/codex-native.ts', 'apps/desktop/src/main/dev-codex.ts', 'apps/desktop/src/main/answer.ts', 'apps/desktop/src/main/ipc.ts', 'apps/desktop/src/main/runner.ts', 'apps/desktop/src/main/team-runner.ts', 'apps/desktop/src/main/first-line.ts', 'apps/desktop/src/main/aside-ipc.ts', 'apps/desktop/src/main/midstream-followup.ts']

describe('where a message that comes mid-answer can erase shown words', () => {
  it('leaves the drop flag only on the first line that the lead\'s own words replace, never on a reset of the answer', () => {
    expect(PRODUCT.flatMap(file => lines(file, /onReset\?*\.?\(true\)|drop: true|dropDraft/)).map(at => at.replace(/:\d+$/, ''))).toEqual(['apps/desktop/src/main/ipc.ts', 'apps/desktop/src/main/ipc.ts'])
    expect(source('apps/desktop/src/main/ipc.ts')).toContain("hide: () => broadcast({ type: 'chat:token', channel, text: '', reset: true, drop: true })")
    expect(source('apps/desktop/src/main/ipc.ts')).toContain("hide: () => broadcast({ type: 'chat:token', channel, by, text: '', reset: true, drop: true })")
    expect(source('packages/core/src/engine/types.ts')).toContain('onReset?(tool?: string): void')
    expect(source('packages/core/src/agent-loop.ts')).toContain('onReset?(tool?: string): void')
  })

  it('never puts the written answer into a prompt and never sends the job prompt again in the same session', () => {
    const session = source('packages/core/src/agent-session.ts')
    expect(session).not.toMatch(/lateSteer|session\.answer\)/)
    expect(session.match(/runTools\.call\([^\n]*/g)!.filter(call => /job\.prompt|\.answer/.test(call))).toEqual([])
  })

  it('has no caller of turn/steer left', () => {
    expect(PRODUCT.flatMap(file => lines(file, /turn\/steer/))).toEqual([])
  })

  it('takes a message said mid-work through the same first-line call as any message, without the call that hides a first line', () => {
    const answer = source('apps/desktop/src/main/answer.ts')
    expect(answer.match(/beginFirstLine\(/g)).toHaveLength(1)
    expect(answer).toContain('if (words.length) void ack(words.at(-1)!, undefined)')
    expect(answer).toContain('firstLine: () => firstLineState(channel)')
  })

  it('starts each runtime as the leader of its own process group', () => {
    expect(source('apps/desktop/src/main/engine-claude-session.ts')).toContain('spawnRuntime({ ...options, killTree: true })')
    expect(source('apps/desktop/src/main/dev-rpc.ts')).toContain('killTree: true')
  })
})
