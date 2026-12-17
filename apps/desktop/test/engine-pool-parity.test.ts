import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'

const ENGINES = ['apps/desktop/src/main/engine-claude.ts', 'apps/desktop/src/main/engine-codex.ts']
const method = (text: string, head: RegExp): string => { const at = text.search(head); const next = text.slice(at + 1).search(/\n  (?:async \*?)?[a-zA-Z]+\(/); return text.slice(at, next < 0 ? undefined : at + 1 + next) }

it('every vendor takes its turns through the same worker pool, so the same team runs the same number of bots side by side on Claude and on Codex', async () => {
  for (const file of ENGINES) {
    const text = await readFile(file, 'utf8')
    for (const head of [/\n  async runTools\(job: ToolSessionJob\)/, /\n  async \*run\(job: EngineJobInput\)/]) {
      const body = method(text, head)
      expect(body, `${file} ${head}`).toContain('await workerPool.lease(job.signal)')
      expect(body, `${file} ${head}`).toContain('lease.end()')
    }
  }
  const codex = await readFile(ENGINES[1]!, 'utf8')
  expect(method(codex, /\n  async runTools\(job: ToolSessionJob\)/)).toContain('job = slotted(job, lease)')
})
