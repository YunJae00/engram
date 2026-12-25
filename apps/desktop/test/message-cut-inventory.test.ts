import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (file: string): string => readFileSync(resolve(file), 'utf8')
const lines = (file: string, pattern: RegExp): string[] => source(file).split('\n').flatMap((text, at) => pattern.test(text) ? [`${file}:${at + 1}`] : [])
const PRODUCT = ['packages/core/src/agent-session.ts', 'packages/core/src/agent-loop.ts', 'packages/core/src/engine/types.ts', 'apps/desktop/src/main/engine-claude-session.ts', 'apps/desktop/src/main/codex-native.ts', 'apps/desktop/src/main/answer.ts', 'apps/desktop/src/main/ipc.ts', 'apps/desktop/src/main/runner.ts', 'apps/desktop/src/main/team-runner.ts', 'apps/desktop/src/main/aside-ipc.ts', 'apps/desktop/src/main/midstream-followup.ts']

describe('where a message that comes mid-answer can erase shown words', () => {
  it('never drops shown words: no first line is hidden and no reset of the answer erases text', () => {
    expect(PRODUCT.flatMap(file => lines(file, /onReset\?*\.?\(true\)|drop: true|dropDraft/))).toEqual([])
    expect(source('apps/desktop/src/shared/ipc-types-2.ts')).not.toContain('drop?: boolean')
    expect(source('packages/core/src/engine/types.ts')).toContain('onReset?(tool?: string): void')
    expect(source('packages/core/src/agent-loop.ts')).toContain('onReset?(tool?: string): void')
  })

  it('never puts the written answer into a prompt and never sends the job prompt again in the same session', () => {
    const session = source('packages/core/src/agent-session.ts')
    expect(session).not.toMatch(/lateSteer|session\.answer\)/)
    expect(session.match(/\brunTools\([^\n]*/g)!.filter(call => /job\.prompt|\.answer/.test(call))).toEqual([])
  })

  it('has no caller of turn/steer left', () => {
    expect(PRODUCT.flatMap(file => lines(file, /turn\/steer/))).toEqual([])
  })

  it('takes a message said mid-work straight to the running lead as a steer, with no first-line call of its own', () => {
    const answer = source('apps/desktop/src/main/answer.ts')
    expect(answer).not.toMatch(/beginFirstLine|firstLineState|ack\(/)
    expect(answer).toContain('const steer = takeSteer && !resultRow && ((): string[] => { const words = takeSteer(); heard.push(...words); if (words.length) replying = true; return words })')
  })

  it('starts each runtime as the leader of its own process group', () => {
    expect(source('apps/desktop/src/main/engine-claude-session.ts')).toContain('spawnRuntime({ ...options, killTree: true })')
    expect(source('apps/desktop/src/main/dev-rpc.ts')).toContain('killTree: true')
  })
})
