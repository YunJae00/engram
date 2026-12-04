import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SCANNED = ['apps/desktop/src/main', 'packages/core/src']
const CARRIER = /^(engine-|codex-|claude-)[^/]*\.ts$/
const COMPARE = /\b(?:engine\.id|engineId)\s*[!=]==?\s*'(claude|codex)'/g

const files = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !CARRIER.test(entry.name) ? [join(dir, entry.name)] : [])

function oneEngineChoices(read: (file: string) => string = file => readFileSync(join(ROOT, file), 'utf8')): string[] {
  return SCANNED.flatMap(files).flatMap(file => read(file).split('\n').flatMap((line, at) => {
    const named = new Set([...line.matchAll(COMPARE)].map(match => match[1]))
    return named.size === 1 ? [`${relative(ROOT, join(ROOT, file))}:${at + 1} ${[...named][0]}`] : []
  }))
}

describe('no product file outside the carriers picks a text, a check or a retry for one engine', () => {
  it('lists every line that tells one engine apart from the other, today three', () => {
    expect(oneEngineChoices()).toEqual([
      'apps/desktop/src/main/ipc.ts:322 codex',
      'apps/desktop/src/main/ipc.ts:2372 codex',
      'apps/desktop/src/main/team-runner.ts:166 claude',
    ])
  })

  it('a planted comparison that names one engine is caught, and one that names both is not', () => {
    const planted = (file: string) => file.endsWith('agent-session.ts') ? 'const both = engine.id === \'claude\' || engine.id === \'codex\'\nconst line = engine.id === \'codex\' ? RETRY : undefined' : ''
    expect(oneEngineChoices(planted)).toEqual(['packages/core/src/agent-session.ts:2 codex'])
  })
})
