import { expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileWorkTools } from '../src/file-work.js'
import { runToolSession } from '../src/agent-session.js'
import { MockEngine } from '../src/engine/mock.js'
import type { EngineCwd, ToolSessionJob, ToolSessionResult } from '../src/engine/types.js'
import { unwrapped } from './outside-text.js'

class Planner extends MockEngine {
  constructor(private script: (job: ToolSessionJob) => Promise<ToolSessionResult>) { super() }
  runTools(job: ToolSessionJob) { return this.script(job) }
}

it('completes a file workflow through the real session and storage tools without desktop access', async () => {
  await mkdir('tmp', { recursive: true })
  const root = await mkdtemp(resolve('tmp/hybrid-session-'))
  try {
    const path = join(root, 'source.json')
    await writeFile(path, '{"count":2,"untouched":"keep"}')
    let draft = ''
    const engine = new Planner(async (job) => {
      const invoke = async (name: string, args: Record<string, unknown> = {}) => {
        const result = await job.tools.find((tool) => tool.name === name)!.run(args)
        return typeof result === 'string' ? result : result.text
      }
      const json = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(unwrapped(await invoke(name, args)).split('\n(')[0]!)
      expect(job.system).not.toContain('work in the apps on this computer')
      expect(job.tools.some((tool) => tool.name === 'desktop_action')).toBe(false)
      expect(job.tools.some((tool) => tool.name === 'read_live_document')).toBe(false)
      expect(job.tools.some((tool) => tool.name === 'task_plan')).toBe(false)
      const source = await json('file_read', { path })
      const output = await json('file_create_copy', { name: 'revised.json', sourcePath: path, expectedSha256: source.sha256, content: '{"count":3,"untouched":"keep"}' })
      expect(JSON.parse(output.content)).toEqual({ count: 3, untouched: 'keep' })
      draft = `Created and verified a separate copy of ${String(output.content).length} characters. Original unchanged.`
      return { answer: draft }
    })
    const result = await runToolSession({ engine, workdir: root as EngineCwd, tools: fileWorkTools({ directory: join(root, 'outputs'), approveRead: async () => true }) }, 'Revise the count in a separate file copy.')
    expect(result.incomplete).toBeUndefined()
    expect(result.answer).toBe(draft)
    expect(result.files).toEqual([{ name: 'revised.json', href: expect.stringMatching(/^[0-9a-f-]{36}-revised\.json$/) }])
    expect(result.steps.find((step) => step.tool === 'file_create_copy')!.args).not.toHaveProperty('content')
    expect(JSON.parse(await readFile(path, 'utf8')).count).toBe(2)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('does not label a failed file write complete when the model says done', async () => {
  const engine = new Planner(async (job) => {
    await job.tools.find((tool) => tool.name === 'file_create_copy')!.run({ name: 'x.json', content: 'invalid' })
    return { answer: 'Done.' }
  })
  const result = await runToolSession({ engine, workdir: resolve('tmp') as EngineCwd, tools: fileWorkTools({ directory: resolve('tmp/not-written'), approveRead: async () => false }) }, 'Create JSON.')
  expect(result.incomplete).toBeDefined()
  expect(result.answer).toBe('Done.')
})
